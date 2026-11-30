import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */

const EST: CodeFile['variants'] = {
  go: {
    file: 'estimate.go',
    source: `// estimate.go: gợi ý tìm kiếm cho một sàn TMĐT lớn
package main

import "fmt"

func main() {
	const dau = 50e6                      // người dùng hoạt động mỗi ngày «naive»
	searches := dau * 10                  // 10 lần tìm/người/ngày = 500 triệu «naive»
	const chars = 15                      // gõ trung bình 15 ký tự mỗi lần tìm «naive»

	naiveQPS := searches * chars / 86_400 // mỗi phím 1 request ≈ 87k/s «naive»
	debounced := searches * 4 / 86_400    // debounce 150 ms + ≥ 2 ký tự ≈ 23k/s «origin»
	originQPS := debounced * 0.5          // 50% trúng cache trình duyệt/CDN ≈ 12k/s «origin»
	peak := originQPS * 2                 // ≈ 23k/s lúc cao điểm «origin»

	const kept = 10e6                     // chỉ giữ truy vấn xuất hiện ≥ 20 lần/tuần «trie»
	nodes := kept * 20 * 0.5              // ~20 ký tự, chia sẻ tiền tố ~50% ≈ 100 triệu nút «trie»
	const nodeBytes = 100                 // con trỏ con + top-5 (5 con trỏ) «trie»
	trieRAM := nodes * nodeBytes          // ≈ 10 GB: vừa RAM một máy «trie»

	const budgetMs = 100                  // từ lúc ngừng gõ tới lúc thấy gợi ý «trie»
	const rttMs = 40                      // mạng di động tới edge/region «trie»
	fmt.Println(naiveQPS, peak, trieRAM, budgetMs-rttMs)
}
`,
  },
  node: {
    file: 'estimate.ts',
    source: `// estimate.ts: gợi ý tìm kiếm cho một sàn TMĐT lớn
const dau = 50_000_000;                     // người dùng hoạt động mỗi ngày «naive»
const searches = dau * 10;                  // 10 lần tìm/người/ngày = 500 triệu «naive»
const chars = 15;                           // gõ trung bình 15 ký tự mỗi lần tìm «naive»

const naiveQps = (searches * chars) / 86_400; // mỗi phím 1 request ≈ 87k/s «naive»
const debounced = (searches * 4) / 86_400;  // debounce 150 ms + ≥ 2 ký tự ≈ 23k/s «origin»
const originQps = debounced * 0.5;          // 50% trúng cache trình duyệt/CDN ≈ 12k/s «origin»
const peak = originQps * 2;                 // ≈ 23k/s lúc cao điểm «origin»

const kept = 10_000_000;                    // chỉ giữ truy vấn xuất hiện ≥ 20 lần/tuần «trie»
const nodes = kept * 20 * 0.5;              // ~20 ký tự, chia sẻ tiền tố ~50% ≈ 100 triệu nút «trie»
const nodeBytes = 100;                      // con trỏ con + top-5 (5 con trỏ) «trie»
const trieRam = nodes * nodeBytes;          // ≈ 10 GB: vừa RAM một máy «trie»

const budgetMs = 100;                       // từ lúc ngừng gõ tới lúc thấy gợi ý «trie»
const rttMs = 40;                           // mạng di động tới edge/region «trie»
console.log({ naiveQps, peak, trieRam, serverBudgetMs: budgetMs - rttMs });
`,
  },
  java: {
    file: 'Estimate.java',
    source: `// Estimate.java: gợi ý tìm kiếm cho một sàn TMĐT lớn
public class Estimate {
  public static void main(String[] args) {
    double dau = 50_000_000;                  // người dùng hoạt động mỗi ngày «naive»
    double searches = dau * 10;               // 10 lần tìm/người/ngày = 500 triệu «naive»
    int chars = 15;                           // gõ trung bình 15 ký tự mỗi lần tìm «naive»

    double naiveQps = searches * chars / 86_400; // mỗi phím 1 request ≈ 87k/s «naive»
    double debounced = searches * 4 / 86_400; // debounce 150 ms + ≥ 2 ký tự ≈ 23k/s «origin»
    double originQps = debounced * 0.5;       // 50% trúng cache trình duyệt/CDN ≈ 12k/s «origin»
    double peak = originQps * 2;              // ≈ 23k/s lúc cao điểm «origin»

    double kept = 10_000_000;                 // chỉ giữ truy vấn xuất hiện ≥ 20 lần/tuần «trie»
    double nodes = kept * 20 * 0.5;           // ~20 ký tự, chia sẻ tiền tố ~50% ≈ 100 triệu nút «trie»
    int nodeBytes = 100;                      // con trỏ con + top-5 (5 con trỏ) «trie»
    double trieRam = nodes * nodeBytes;       // ≈ 10 GB: vừa RAM một máy «trie»

    int budgetMs = 100;                       // từ lúc ngừng gõ tới lúc thấy gợi ý «trie»
    int rttMs = 40;                           // mạng di động tới edge/region «trie»
    System.out.printf("%.0f/s → %.0f/s, %.1e B, còn %d ms%n", naiveQps, peak, trieRam, budgetMs - rttMs);
  }
}
`,
  },
  csharp: {
    file: 'Estimate.cs',
    source: `// Estimate.cs: gợi ý tìm kiếm cho một sàn TMĐT lớn
double dau = 50_000_000;                    // người dùng hoạt động mỗi ngày «naive»
double searches = dau * 10;                 // 10 lần tìm/người/ngày = 500 triệu «naive»
int chars = 15;                             // gõ trung bình 15 ký tự mỗi lần tìm «naive»

double naiveQps = searches * chars / 86_400; // mỗi phím 1 request ≈ 87k/s «naive»
double debounced = searches * 4 / 86_400;   // debounce 150 ms + ≥ 2 ký tự ≈ 23k/s «origin»
double originQps = debounced * 0.5;         // 50% trúng cache trình duyệt/CDN ≈ 12k/s «origin»
double peak = originQps * 2;                // ≈ 23k/s lúc cao điểm «origin»

double kept = 10_000_000;                   // chỉ giữ truy vấn xuất hiện ≥ 20 lần/tuần «trie»
double nodes = kept * 20 * 0.5;             // ~20 ký tự, chia sẻ tiền tố ~50% ≈ 100 triệu nút «trie»
int nodeBytes = 100;                        // con trỏ con + top-5 (5 con trỏ) «trie»
double trieRam = nodes * nodeBytes;         // ≈ 10 GB: vừa RAM một máy «trie»

int budgetMs = 100;                         // từ lúc ngừng gõ tới lúc thấy gợi ý «trie»
int rttMs = 40;                             // mạng di động tới edge/region «trie»
Console.WriteLine($"{naiveQps:N0}/s → {peak:N0}/s, {trieRam:E1} B, còn {budgetMs - rttMs} ms");
`,
  },
  rust: {
    file: 'estimate.rs',
    source: `// estimate.rs: gợi ý tìm kiếm cho một sàn TMĐT lớn
fn main() {
    let dau = 50_000_000f64;                  // người dùng hoạt động mỗi ngày «naive»
    let searches = dau * 10.0;                // 10 lần tìm/người/ngày = 500 triệu «naive»
    let chars = 15.0;                         // gõ trung bình 15 ký tự mỗi lần tìm «naive»

    let naive_qps = searches * chars / 86_400.0; // mỗi phím 1 request ≈ 87k/s «naive»
    let debounced = searches * 4.0 / 86_400.0; // debounce 150 ms + ≥ 2 ký tự ≈ 23k/s «origin»
    let origin_qps = debounced * 0.5;         // 50% trúng cache trình duyệt/CDN ≈ 12k/s «origin»
    let peak = origin_qps * 2.0;              // ≈ 23k/s lúc cao điểm «origin»

    let kept = 10_000_000.0;                  // chỉ giữ truy vấn xuất hiện ≥ 20 lần/tuần «trie»
    let nodes = kept * 20.0 * 0.5;            // ~20 ký tự, chia sẻ tiền tố ~50% ≈ 100 triệu nút «trie»
    let node_bytes = 100.0;                   // con trỏ con + top-5 (5 con trỏ) «trie»
    let trie_ram = nodes * node_bytes;        // ≈ 10 GB: vừa RAM một máy «trie»

    let budget_ms = 100;                      // từ lúc ngừng gõ tới lúc thấy gợi ý «trie»
    let rtt_ms = 40;                          // mạng di động tới edge/region «trie»
    println!("{naive_qps:.0}/s → {peak:.0}/s, {trie_ram:.1e} B, còn {} ms", budget_ms - rtt_ms);
}
`,
  },
};

const TRIE: CodeFile['variants'] = {
  go: {
    file: 'trie.go',
    source: `// trie.go: build offline từ log, phục vụ online
type Node struct { «node»
	Children map[rune]*Node // ký tự → Node «node»
	Top      []Item         // top-5 (freq, query) của MỌI từ dưới node này «node»
} «node»
type Item struct {
	Freq  int
	Query string
}

func Build(freqs map[string]int, k int) *Node { // freqs: {query: số lần} trong 7 ngày «build»
	root := &Node{Children: map[rune]*Node{}} «build»
	for q, f := range freqs { «build»
		if isBanned(q) { // lọc từ cấm NGAY KHI BUILD «build»
			continue
		}
		node := root «build»
		for _, ch := range q { «build»
			if node.Children[ch] == nil { «build»
				node.Children[ch] = &Node{Children: map[rune]*Node{}} «build»
			}
			node = node.Children[ch] «build»
			updateTop(&node.Top, Item{f, q}, k) // mỗi nút trên đường đi giữ top-k «build,topk»
		}
	}
	return root «build»
}

func updateTop(top *[]Item, it Item, k int) { «topk»
	*top = append(*top, it) «topk»
	slices.SortFunc(*top, func(a, b Item) int { return b.Freq - a.Freq }) «topk»
	*top = (*top)[:min(k, len(*top))] «topk»
}

func Suggest(root *Node, prefix string) []string { // O(len(prefix)), không duyệt cây con «walk,suggest»
	node := root «walk,suggest»
	for _, ch := range prefix { «walk,suggest»
		if node = node.Children[ch]; node == nil { «walk,suggest»
			return nil «walk,suggest»
		}
	}
	out := make([]string, 0, len(node.Top)) «topk,suggest»
	for _, it := range node.Top { «topk,suggest»
		out = append(out, it.Query) «topk,suggest»
	}
	return out «topk,suggest»
}

// Cách B: hỏi thẳng DB mỗi lần gõ phím (pgx)
func SuggestSQL(ctx context.Context, db *pgxpool.Pool, prefix string) []string { «sql»
	rows, _ := db.Query(ctx, "SELECT query, freq FROM query_freq WHERE query LIKE $1 "+ «sql,sqlexec»
		"ORDER BY freq DESC LIMIT 5", prefix+"%") // đọc MỌI dòng khớp rồi sort «sql»
	all, _ := pgx.CollectRows(rows, pgx.RowToStructByPos[QueryFreq]) «sqlfilter»
	return queriesExcept(all, isBanned) // lọc sau → có thể thiếu «sqlfilter»
}

// Job hằng tuần + bản bù hằng ngày cho xu hướng mới
func Rebuild(ctx context.Context, logs7d, logs1d LogSource) error { «rebuild,rebuildfn»
	freqs := aggregate(logs7d, 20) // min_count=20: bỏ truy vấn quá hiếm, typo «rebuild,merge»
	for q, f := range aggregate(logs1d, 1) { «rebuild,merge»
		freqs[q] += 7 * f // hôm nay "đáng giá" hơn tuần trước «rebuild,merge»
	}
	snap := Build(freqs, 5) «rebuild»
	_, err := s3c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("trie"), «rebuild,upload»
		Key: aws.String(today() + ".bin"), Body: bytes.NewReader(serialize(snap))}) // trie server tải, đổi nguyên khối «rebuild,upload»
	return err
}
`,
  },
  node: {
    file: 'trie.ts',
    source: `// trie.ts: build offline từ log, phục vụ online
class TrieNode { «node»
  children = new Map<string, TrieNode>();       // ký tự → node «node»
  top: [number, string][] = [];                 // top-5 (freq, query) của MỌI từ dưới node này «node»
} «node»

export function build(freqs: Map<string, number>, k = 5) { // freqs: {query: số lần} trong 7 ngày «build»
  const root = new TrieNode(); «build»
  for (const [q, f] of freqs) { «build»
    if (isBanned(q)) continue;                  // lọc từ cấm NGAY KHI BUILD «build»
    let node = root; «build»
    for (const ch of q) { «build»
      if (!node.children.has(ch)) node.children.set(ch, new TrieNode()); «build»
      node = node.children.get(ch)!; «build»
      updateTop(node.top, [f, q], k);           // mỗi nút trên đường đi giữ top-k «build,topk»
    }
  }
  return root; «build»
}

function updateTop(top: [number, string][], item: [number, string], k: number) { «topk»
  top.push(item); «topk»
  top.sort((a, b) => b[0] - a[0]); «topk»
  top.length = Math.min(top.length, k); «topk»
}

export function suggest(root: TrieNode, prefix: string): string[] { // O(len(prefix)), không duyệt cây con «walk,suggest»
  let node: TrieNode | undefined = root; «walk,suggest»
  for (const ch of prefix) { «walk,suggest»
    node = node.children.get(ch); «walk,suggest»
    if (!node) return []; «walk,suggest»
  }
  return node.top.map(([, q]) => q); «topk,suggest»
}

// Cách B: hỏi thẳng DB mỗi lần gõ phím (pg)
export async function suggestSql(pool: Pool, prefix: string) { «sql»
  const { rows } = await pool.query("SELECT query, freq FROM query_freq WHERE query LIKE $1 " + «sql,sqlexec»
                                    "ORDER BY freq DESC LIMIT 5", [prefix + "%"]); // đọc MỌI dòng khớp rồi sort «sql»
  return rows.map((r) => r.query).filter((q) => !isBanned(q)); // lọc sau → có thể thiếu «sqlfilter»
}

// Job hằng tuần + bản bù hằng ngày cho xu hướng mới
export async function rebuild(logs7d: Logs, logs1d: Logs) { «rebuild,rebuildfn»
  const freqs = aggregate(logs7d, { minCount: 20 });  // bỏ truy vấn quá hiếm, typo «rebuild,merge»
  for (const [q, f] of aggregate(logs1d)) «rebuild,merge»
    freqs.set(q, (freqs.get(q) ?? 0) + 7 * f);        // hôm nay "đáng giá" hơn tuần trước «rebuild,merge»
  const snap = build(freqs); «rebuild»
  await s3.send(new PutObjectCommand({ Bucket: "trie", Key: today() + ".bin", «rebuild,upload»
                                       Body: serialize(snap) })); // trie server tải, đổi nguyên khối «rebuild,upload»
}
`,
  },
  java: {
    file: 'Trie.java',
    source: `// Trie.java: build offline từ log, phục vụ online
static final class Node { «node»
  final Map<Character, Node> children = new HashMap<>(); // ký tự → Node «node»
  final List<Entry> top = new ArrayList<>();             // top-5 (freq, query) của MỌI từ dưới node này «node»
} «node»
record Entry(long freq, String query) {}

static Node build(Map<String, Long> freqs, int k) {      // freqs: {query: số lần} trong 7 ngày «build»
  Node root = new Node(); «build»
  freqs.forEach((q, f) -> { «build»
    if (isBanned(q)) return;                             // lọc từ cấm NGAY KHI BUILD «build»
    Node node = root; «build»
    for (char ch : q.toCharArray()) { «build»
      node = node.children.computeIfAbsent(ch, c -> new Node()); «build»
      updateTop(node.top, new Entry(f, q), k);           // mỗi nút trên đường đi giữ top-k «build,topk»
    }
  });
  return root; «build»
}

static void updateTop(List<Entry> top, Entry e, int k) { «topk»
  top.add(e); «topk»
  top.sort(Comparator.comparingLong(Entry::freq).reversed()); «topk»
  if (top.size() > k) top.remove(k); «topk»
}

static List<String> suggest(Node root, String prefix) {  // O(len(prefix)), không duyệt cây con «walk,suggest»
  Node node = root; «walk,suggest»
  for (char ch : prefix.toCharArray()) { «walk,suggest»
    node = node.children.get(ch); «walk,suggest»
    if (node == null) return List.of(); «walk,suggest»
  }
  return node.top.stream().map(Entry::query).toList(); «topk,suggest»
}

// Cách B: hỏi thẳng DB mỗi lần gõ phím (JdbcTemplate)
List<String> suggestSql(String prefix) { «sql»
  List<String> rows = jdbc.query("SELECT query, freq FROM query_freq WHERE query LIKE ? " + «sql,sqlexec»
      "ORDER BY freq DESC LIMIT 5", (rs, i) -> rs.getString("query"), prefix + "%"); // đọc MỌI dòng khớp rồi sort «sql»
  return rows.stream().filter(q -> !isBanned(q)).toList(); // lọc sau → có thể thiếu «sqlfilter»
}

// Job hằng tuần + bản bù hằng ngày cho xu hướng mới
void rebuild(LogSource logs7d, LogSource logs1d) { «rebuild,rebuildfn»
  Map<String, Long> freqs = aggregate(logs7d, 20);       // min_count=20: bỏ truy vấn quá hiếm, typo «rebuild,merge»
  aggregate(logs1d, 1).forEach((q, f) -> «rebuild,merge»
      freqs.merge(q, 7 * f, Long::sum));                 // hôm nay "đáng giá" hơn tuần trước «rebuild,merge»
  Node snap = build(freqs, 5); «rebuild»
  s3.putObject(PutObjectRequest.builder().bucket("trie").key(today() + ".bin").build(), «rebuild,upload»
      RequestBody.fromBytes(serialize(snap)));           // trie server tải, đổi nguyên khối «rebuild,upload»
}
`,
  },
  csharp: {
    file: 'Trie.cs',
    source: `// Trie.cs: build offline từ log, phục vụ online
class Node «node»
{
    public Dictionary<char, Node> Children { get; } = new();     // ký tự → Node «node»
    public List<(long Freq, string Query)> Top { get; } = new(); // top-5 (freq, query) của MỌI từ dưới node này «node»
}

static Node Build(Dictionary<string, long> freqs, int k = 5)    // freqs: {query: số lần} trong 7 ngày «build»
{
    var root = new Node(); «build»
    foreach (var (q, f) in freqs) «build»
    {
        if (IsBanned(q)) continue;                    // lọc từ cấm NGAY KHI BUILD «build»
        var node = root; «build»
        foreach (var ch in q) «build»
        {
            if (!node.Children.TryGetValue(ch, out var next)) node.Children[ch] = next = new Node(); «build»
            node = next; «build»
            UpdateTop(node.Top, (f, q), k);           // mỗi nút trên đường đi giữ top-k «build,topk»
        }
    }
    return root; «build»
}

static void UpdateTop(List<(long Freq, string Query)> top, (long, string) item, int k) «topk»
{
    top.Add(item); «topk»
    top.Sort((a, b) => b.Freq.CompareTo(a.Freq)); «topk»
    if (top.Count > k) top.RemoveRange(k, top.Count - k); «topk»
}

static List<string> Suggest(Node root, string prefix)         // O(len(prefix)), không duyệt cây con «walk,suggest»
{
    var node = root; «walk,suggest»
    foreach (var ch in prefix) «walk,suggest»
        if (!node.Children.TryGetValue(ch, out node)) return []; «walk,suggest»
    return node.Top.Select(t => t.Query).ToList(); «topk,suggest»
}

// Cách B: hỏi thẳng DB mỗi lần gõ phím (Npgsql + Dapper)
async Task<List<string>> SuggestSqlAsync(string prefix) «sql»
{
    var rows = await db.QueryAsync<(string Query, long Freq)>("SELECT query, freq FROM query_freq WHERE query LIKE @p " + «sql,sqlexec»
        "ORDER BY freq DESC LIMIT 5", new { p = prefix + "%" }); // đọc MỌI dòng khớp rồi sort «sql»
    return rows.Select(r => r.Query).Where(q => !IsBanned(q)).ToList(); // lọc sau → có thể thiếu «sqlfilter»
}

// Job hằng tuần + bản bù hằng ngày cho xu hướng mới
async Task RebuildAsync(LogSource logs7d, LogSource logs1d) «rebuild,rebuildfn»
{
    var freqs = Aggregate(logs7d, minCount: 20);          // bỏ truy vấn quá hiếm, typo «rebuild,merge»
    foreach (var (q, f) in Aggregate(logs1d)) «rebuild,merge»
        freqs[q] = freqs.GetValueOrDefault(q) + 7 * f;    // hôm nay "đáng giá" hơn tuần trước «rebuild,merge»
    var snap = Build(freqs); «rebuild»
    await s3.PutObjectAsync(new PutObjectRequest { BucketName = "trie", Key = Today() + ".bin", «rebuild,upload»
        InputStream = Serialize(snap) });                 // trie server tải, đổi nguyên khối «rebuild,upload»
}
`,
  },
  rust: {
    file: 'trie.rs',
    source: `// trie.rs: build offline từ log, phục vụ online
#[derive(Default)]
struct Node { «node»
    children: HashMap<char, Node>,  // ký tự → Node «node»
    top: Vec<(u64, String)>,        // top-5 (freq, query) của MỌI từ dưới node này «node»
} «node»

fn build(freqs: &HashMap<String, u64>, k: usize) -> Node { // freqs: {query: số lần} trong 7 ngày «build»
    let mut root = Node::default(); «build»
    for (q, &f) in freqs { «build»
        if is_banned(q) { continue; }   // lọc từ cấm NGAY KHI BUILD «build»
        let mut node = &mut root; «build»
        for ch in q.chars() { «build»
            node = node.children.entry(ch).or_default(); «build»
            update_top(&mut node.top, (f, q.clone()), k); // mỗi nút trên đường đi giữ top-k «build,topk»
        }
    }
    root «build»
}

fn update_top(top: &mut Vec<(u64, String)>, item: (u64, String), k: usize) { «topk»
    top.push(item); «topk»
    top.sort_by(|a, b| b.0.cmp(&a.0)); «topk»
    top.truncate(k); «topk»
}

fn suggest(root: &Node, prefix: &str) -> Vec<String> { // O(len(prefix)), không duyệt cây con «walk,suggest»
    let mut node = root; «walk,suggest»
    for ch in prefix.chars() { «walk,suggest»
        match node.children.get(&ch) { «walk,suggest»
            Some(n) => node = n,
            None => return vec![], «walk,suggest»
        }
    }
    node.top.iter().map(|(_, q)| q.clone()).collect() «topk,suggest»
}

// Cách B: hỏi thẳng DB mỗi lần gõ phím (sqlx)
async fn suggest_sql(db: &PgPool, prefix: &str) -> sqlx::Result<Vec<String>> { «sql»
    let rows: Vec<(String, i64)> = sqlx::query_as(concat!("SELECT query, freq FROM query_freq WHERE query LIKE $1 ", «sql,sqlexec»
        "ORDER BY freq DESC LIMIT 5")).bind(format!("{prefix}%")).fetch_all(db).await?; // đọc MỌI dòng khớp rồi sort «sql»
    Ok(rows.into_iter().map(|(q, _)| q).filter(|q| !is_banned(q)).collect()) // lọc sau → có thể thiếu «sqlfilter»
}

// Job hằng tuần + bản bù hằng ngày cho xu hướng mới
async fn rebuild(s3: &aws_sdk_s3::Client, logs_7d: &Logs, logs_1d: &Logs) -> anyhow::Result<()> { «rebuild,rebuildfn»
    let mut freqs = aggregate(logs_7d, 20);               // min_count=20: bỏ truy vấn quá hiếm, typo «rebuild,merge»
    for (q, f) in aggregate(logs_1d, 1) { «rebuild,merge»
        *freqs.entry(q).or_default() += 7 * f;            // hôm nay "đáng giá" hơn tuần trước «rebuild,merge»
    }
    let snap = build(&freqs, 5); «rebuild»
    s3.put_object().bucket("trie").key(format!("{}.bin", today())) «rebuild,upload»
        .body(ByteStream::from(serialize(&snap))).send().await?; // trie server tải, đổi nguyên khối «rebuild,upload»
    Ok(())
}
`,
  },
};

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: app client (desktop/CLI) có ô tìm kiếm, cùng logic với bản web
type SuggestBox struct {
	cache  map[string][]string // prefix → gợi ý (trong phiên)
	timer  *time.Timer
	cancel context.CancelFunc
}

func (b *SuggestBox) OnInput(text string) { «debounce»
	if b.timer != nil {
		b.timer.Stop() // gõ tiếp → huỷ hẹn giờ cũ «debounce»
	}
	b.timer = time.AfterFunc(150*time.Millisecond, func() { b.suggest(normalize(text)) }) // debounce «debounce»
}

func (b *SuggestBox) suggest(q string) { // normalize: thường hoá, bỏ dấu
	if utf8.RuneCountInString(q) < 2 { // 1 ký tự: quá chung chung
		b.render(nil)
		return
	}
	if items, ok := b.cache[q]; ok { // gõ lùi (backspace): không gọi mạng «cachehit»
		b.render(items)
		return
	}
	if b.cancel != nil {
		b.cancel() // huỷ request cũ: tránh về sai thứ tự «fetch»
	}
	ctx, cancel := context.WithCancel(context.Background()) «fetch»
	b.cancel = cancel
	req, _ := http.NewRequestWithContext(ctx, "GET", base+"/v1/suggest?q="+url.QueryEscape(q), nil) «fetch»
	res, err := http.DefaultClient.Do(req) «fetch»
	if err != nil {
		return // bị huỷ hoặc lỗi mạng
	}
	defer res.Body.Close()
	var body struct{ Items []string }
	json.NewDecoder(res.Body).Decode(&body)
	b.cache[q] = body.Items «cacheset»
	b.render(body.Items)
}

// suggest-service: mux.HandleFunc("GET /v1/suggest", handleSuggest) «service»
func handleSuggest(w http.ResponseWriter, r *http.Request) { «service,handle»
	q := r.URL.Query().Get("q") «service»
	shard := shardMap.Lookup(q) // khoảng tiền tố → trie server «service,shard»
	items := blocklist.Filter(shard.Suggest(r.Context(), q)) // lọc khẩn cấp, không chờ build «service,block»
	w.Header().Set("Cache-Control", "public, max-age=3600") // CDN giữ 1 giờ «service,cachectl»
	json.NewEncoder(w).Encode(map[string]any{"q": q, "items": items}) «service»
}
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: ô tìm kiếm trên trình duyệt
const cache = new Map<string, string[]>();        // prefix → gợi ý (trong phiên)
let timer: number | undefined, ctrl: AbortController | undefined;
input.addEventListener("input", () => { «debounce»
  clearTimeout(timer);                            // gõ tiếp → huỷ hẹn giờ cũ «debounce»
  timer = setTimeout(() => suggest(normalize(input.value)), 150);   // debounce «debounce»
});

async function suggest(q: string) {               // normalize: thường hoá, bỏ dấu
  if (q.length < 2) return render([]);            // 1 ký tự: quá chung chung
  if (cache.has(q)) return render(cache.get(q)!); // gõ lùi (backspace): không gọi mạng «cachehit»
  ctrl?.abort(); ctrl = new AbortController();    // huỷ request cũ: tránh về sai thứ tự «fetch»
  const res = await fetch("/v1/suggest?q=" + encodeURIComponent(q), { signal: ctrl.signal }); «fetch»
  const items: string[] = (await res.json()).items; // Cache-Control → CDN + browser cache
  cache.set(q, items); «cacheset»
  render(items);
}

// suggest-service.ts (express): GET /v1/suggest?q=ip «service»
app.get("/v1/suggest", async (req, res) => { «service,handle»
  const q = String(req.query.q); «service»
  const shard = SHARD_MAP.lookup(q);              // khoảng tiền tố → trie server «service,shard»
  const items = blocklist.filter(await shard.suggest(q));  // lọc khẩn cấp, không chờ build «service,block»
  res.set("Cache-Control", "public, max-age=3600");        // CDN giữ 1 giờ «service,cachectl»
  res.json({ q, items }); «service»
});
`,
  },
  java: {
    file: 'SuggestBox.java',
    source: `// SuggestBox.java: app client (desktop/Android) có ô tìm kiếm, cùng logic với bản web
final Map<String, List<String>> cache = new ConcurrentHashMap<>(); // prefix → gợi ý (trong phiên)
final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();
ScheduledFuture<?> pending;
CompletableFuture<?> inflight;

void onInput(String text) { «debounce»
  if (pending != null) pending.cancel(false);     // gõ tiếp → huỷ hẹn giờ cũ «debounce»
  pending = timer.schedule(() -> suggest(normalize(text)), 150, TimeUnit.MILLISECONDS); // debounce «debounce»
}

void suggest(String q) {                          // normalize: thường hoá, bỏ dấu
  if (q.length() < 2) { render(List.of()); return; } // 1 ký tự: quá chung chung
  if (cache.containsKey(q)) { render(cache.get(q)); return; } // gõ lùi (backspace): không gọi mạng «cachehit»
  if (inflight != null) inflight.cancel(true);    // huỷ request cũ: tránh về sai thứ tự «fetch»
  var req = HttpRequest.newBuilder(URI.create(BASE + "/v1/suggest?q=" + URLEncoder.encode(q, UTF_8))).build(); «fetch»
  inflight = http.sendAsync(req, BodyHandlers.ofString()) «fetch»
      .thenApply(res -> parseItems(res.body()))
      .thenAccept(items -> { cache.put(q, items); render(items); }); «cacheset»
}

// SuggestController.java: GET /v1/suggest?q=ip «service»
@GetMapping("/v1/suggest") «service,handle»
ResponseEntity<Map<String, Object>> suggestApi(@RequestParam String q) { «service,handle»
  TrieShard shard = shardMap.lookup(q);           // khoảng tiền tố → trie server «service,shard»
  List<String> items = blocklist.filter(shard.suggest(q)); // lọc khẩn cấp, không chờ build «service,block»
  return ResponseEntity.ok().cacheControl(CacheControl.maxAge(Duration.ofHours(1)).cachePublic()) // CDN giữ 1 giờ «service,cachectl»
      .body(Map.of("q", q, "items", items)); «service»
}
`,
  },
  csharp: {
    file: 'SuggestBox.cs',
    source: `// SuggestBox.cs: app client (MAUI/WPF) có ô tìm kiếm, cùng logic với bản web
readonly Dictionary<string, List<string>> cache = new();   // prefix → gợi ý (trong phiên)
CancellationTokenSource? cts;

async void OnTextChanged(string text) «debounce»
{
    cts?.Cancel();                                  // gõ tiếp → huỷ hẹn giờ cũ VÀ request cũ «debounce,fetch»
    cts = new CancellationTokenSource();
    var ct = cts.Token;
    try { await Task.Delay(150, ct); await SuggestAsync(Normalize(text), ct); } // debounce «debounce»
    catch (OperationCanceledException) { }          // bị huỷ: bỏ qua
}

async Task SuggestAsync(string q, CancellationToken ct) // Normalize: thường hoá, bỏ dấu
{
    if (q.Length < 2) { Render([]); return; }        // 1 ký tự: quá chung chung
    if (cache.TryGetValue(q, out var hit)) { Render(hit); return; } // gõ lùi (backspace): không gọi mạng «cachehit»
    var res = await http.GetFromJsonAsync<SuggestRes>("/v1/suggest?q=" + Uri.EscapeDataString(q), ct); «fetch»
    cache[q] = res!.Items; «cacheset»
    Render(res.Items);
}

// suggest-service (minimal API): GET /v1/suggest?q=ip «service»
app.MapGet("/v1/suggest", async (string q, HttpResponse res) => «service,handle»
{
    var shard = shardMap.Lookup(q);                 // khoảng tiền tố → trie server «service,shard»
    var items = blocklist.Filter(await shard.SuggestAsync(q)); // lọc khẩn cấp, không chờ build «service,block»
    res.Headers.CacheControl = "public, max-age=3600";         // CDN giữ 1 giờ «service,cachectl»
    return Results.Ok(new { q, items }); «service»
});
`,
  },
  rust: {
    file: 'client.rs',
    source: `// client.rs: app client (desktop, tokio + reqwest) có ô tìm kiếm, cùng logic với bản web
struct SuggestBox {
    cache: Arc<Mutex<HashMap<String, Vec<String>>>>, // prefix → gợi ý (trong phiên)
    task: Option<JoinHandle<()>>,
}

impl SuggestBox {
    fn on_input(&mut self, text: &str) { «debounce»
        if let Some(t) = self.task.take() { t.abort(); } // gõ tiếp → huỷ hẹn giờ cũ VÀ request cũ «debounce,fetch»
        let (q, cache) = (normalize(text), self.cache.clone());
        self.task = Some(tokio::spawn(async move { «debounce»
            tokio::time::sleep(Duration::from_millis(150)).await; // debounce «debounce»
            if q.chars().count() < 2 { return render(&[]); }     // 1 ký tự: quá chung chung
            if let Some(hit) = cache.lock().unwrap().get(&q) { return render(hit); } // gõ lùi: không gọi mạng «cachehit»
            let url = format!("{BASE}/v1/suggest?q={}", urlencoding::encode(&q)); «fetch»
            let Ok(res) = reqwest::get(url).await else { return }; «fetch»
            let body: SuggestRes = res.json().await.unwrap_or_default();
            render(&body.items);
            cache.lock().unwrap().insert(q, body.items); «cacheset»
        }));
    }
}

// suggest-service (axum): GET /v1/suggest?q=ip «service»
async fn handle(State(s): State<Svc>, Query(p): Query<SuggestQuery>) -> impl IntoResponse { «service,handle»
    let shard = s.shard_map.lookup(&p.q);           // khoảng tiền tố → trie server «service,shard»
    let items = s.blocklist.filter(shard.suggest(&p.q).await); // lọc khẩn cấp, không chờ build «service,block»
    ([(header::CACHE_CONTROL, "public, max-age=3600")], // CDN giữ 1 giờ «service,cachectl»
     Json(json!({ "q": p.q, "items": items }))) «service»
}
`,
  },
};




/* ---------------- Số liệu (tính thật) ---------------- */

const E = (() => {
  const searches = 50e6 * 10;
  const naive = (searches * 15) / 86400;
  const deb = (searches * 4) / 86400;
  const origin = deb * 0.5;
  const peak = origin * 2;
  const nodes = 10e6 * 20 * 0.5;
  const ram = nodes * 100;
  return { searches, naive, deb, origin, peak, nodes, ram };
})();
const kq = (n: number) => `${Math.round(n / 1000)}k`;

const EST_ROWS = [
  { what: 'Lượt tìm', calc: '50 triệu DAU × 10', val: '500 triệu / ngày', so: 'Mỗi lượt tìm gõ ~15 ký tự' },
  { what: 'Mỗi phím 1 request', calc: '500 triệu × 15 / 86 400', val: `≈ ${kq(E.naive)} req/s`, so: 'Lãng phí: phần lớn request bị phím kế tiếp làm vô nghĩa' },
  { what: 'Debounce + ≥ 2 ký tự', calc: '500 triệu × ~4 / 86 400', val: `≈ ${kq(E.deb)} req/s`, so: 'Giảm ~4 lần ngay trên trình duyệt' },
  { what: 'Sau cache', calc: '50% trúng browser/CDN', val: `≈ ${kq(E.origin)}/s, đỉnh ${kq(E.peak)}/s`, so: 'Tiền tố ngắn rất phổ biến → cache cực hiệu quả' },
  { what: 'Kích thước trie', calc: '10 triệu truy vấn × 20 × 0.5 × 100 B', val: `≈ ${Math.round(E.ram / 1e9)} GB RAM`, so: 'Vừa RAM một máy: nhân bản để chịu tải, shard khi lớn thêm' },
  { what: 'Độ trễ', calc: 'budget 100 ms − RTT 40 ms', val: 'server < 10 ms', so: 'Không có chỗ cho truy vấn DB quét nhiều dòng' },
];

/* ---------------- Dữ liệu mẫu và trie thật ---------------- */

const LOG: [string, number][] = [
  ['iphone 15', 9200],
  ['iphone 15 pro max', 8100],
  ['iphone 15 pro', 7000],
  ['iphone hack icloud', 6600],
  ['iphone 13', 5400],
  ['ipad air', 3100],
  ['ipad pro', 2800],
  ['iphone cu', 2600],
  ['ip camera wifi', 1900],
  ['ao khoac nam', 6400],
  ['ao thun', 5800],
  ['ao dai', 4700],
  ['ao khoac nu', 3900],
  ['ao so mi nam', 3300],
  ['ao len', 2500],
  ['am sieu toc', 2100],
  ['may giat', 5200],
  ['may lanh', 4800],
  ['may danh bac', 4000],
  ['may say toc', 3600],
  ['may hut bui', 3000],
  ['may loc nuoc', 2900],
  ['may anh', 1500],
  ['giay the thao', 4400],
  ['tai nghe bluetooth', 5000],
  ['tu lanh', 4300],
];
const BANNED = ['hack', 'danh bac'];
const isBanned = (q: string) => BANNED.some((b) => q.includes(b));

interface TNode {
  ch: string;
  children: Map<string, TNode>;
  top: [number, string][];
}
const mk = (ch: string): TNode => ({ ch, children: new Map(), top: [] });
const ROOT: TNode = (() => {
  const root = mk('');
  for (const [q, f] of LOG) {
    if (isBanned(q)) continue;
    let n = root;
    for (const ch of q) {
      if (!n.children.has(ch)) n.children.set(ch, mk(ch));
      n = n.children.get(ch)!;
      n.top.push([f, q]);
      n.top.sort((a, b) => b[0] - a[0]);
      n.top.length = Math.min(n.top.length, 5);
    }
  }
  return root;
})();
const NODE_COUNT = (() => {
  let c = 0;
  const walk = (n: TNode) => {
    c++;
    n.children.forEach(walk);
  };
  walk(ROOT);
  return c - 1;
})();
const CLEAN = LOG.filter(([q]) => !isBanned(q)).length;
const CHARS = LOG.filter(([q]) => !isBanned(q)).reduce((a, [q]) => a + q.length, 0);

function pathOf(prefix: string): TNode[] {
  const out: TNode[] = [ROOT];
  let n: TNode | undefined = ROOT;
  for (const ch of prefix) {
    n = n?.children.get(ch);
    if (!n) break;
    out.push(n);
  }
  return out;
}
function bestOf(n: TNode) {
  return n.top[0]?.[0] ?? 0;
}

type Prefix = 'ip' | 'ao' | 'may' | 'iphone 15';
const PREFIXES: Prefix[] = ['ip', 'ao', 'may', 'iphone 15'];
const SHARD: Record<string, string> = { a: 's1 (a–h)', i: 's2 (i, nóng)', m: 's3 (j–z)' };

function likeRows(p: string) {
  const rows = LOG.filter(([q]) => q.startsWith(p));
  const byIndex = [...rows].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const byFreq = [...rows].sort((a, b) => b[1] - a[1]);
  const limit5 = byFreq.slice(0, 5);
  const served = limit5.filter(([q]) => !isBanned(q)).map(([q]) => q);
  return { byIndex, byFreq, limit5, served };
}

/* ---------------- Mô hình ---------------- */

type Node = 'client' | 'cdn' | 'api' | 'store' | 'logs' | 'agg' | 'builder' | 'snap';

interface Stat {
  text: string;
  tone: Tone;
}

interface S {
  phase: number;
  view: 'req' | 'est' | 'api' | 'struct' | 'arch';
  req: number;
  est: number;
  apiHl: 'api' | 'data';
  structStep: number;
  shown: Node[];
  hl: Node[];
  pkt: null | { key: string; at: Node; layers: PacketLayer[]; caption?: string };
  typed: string;
  keys: number;
  sent: number;
  browser: string;
  cdn: string;
  lat: string[][];
  result: string[];
  resultTone: Tone;
  storeLines: string[];
  storeHl: number;
  offline: Record<'logs' | 'agg' | 'builder' | 'snap', string[]>;
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'API', 'Cấu trúc', 'Kiến trúc', 'Gõ phím', 'Cập nhật', 'Scale'];

function build(inputs: Record<string, unknown>) {
  const like = String(inputs.ds ?? 'trie') === 'like';
  const rawP = String(inputs.prefix ?? 'ip');
  const P: Prefix = (PREFIXES as string[]).includes(rawP) ? (rawP as Prefix) : 'ip';
  const path = pathOf(P);
  const end = path[path.length - 1];
  const trieTop = end.top.map(([, q]) => q);
  const L = likeRows(P);
  const result = like ? L.served : trieTop;
  const bannedHit = L.limit5.some(([q]) => isBanned(q));
  const shard = SHARD[P[0]] ?? 's3 (j–z)';
  const nKeys = P.length;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    apiHl: 'api',
    structStep: 0,
    shown: [],
    hl: [],
    pkt: null,
    typed: '',
    keys: 0,
    sent: 0,
    browser: 'trống',
    cdn: 'trống',
    lat: [],
    result: [],
    resultTone: 'muted',
    storeLines: [],
    storeHl: -1,
    offline: { logs: [], agg: [], builder: [], snap: [] },
    status: { text: 'Bắt đầu: gợi ý phải hiện ra nhanh hơn người dùng kịp gõ phím tiếp', tone: 'muted' },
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
    title: 'Đề bài: gợi ý khi gõ ô tìm kiếm',
    note: (
      <>
        <p>
          <i>"Người dùng gõ vào ô tìm kiếm của sàn TMĐT; sau mỗi vài ký tự, hiện 5 gợi ý phổ biến nhất bắt đầu bằng phần đã gõ."</i> Bài này
          kiểm tra bạn có biết chọn <b>cấu trúc dữ liệu đúng</b> và tách việc nặng ra khỏi đường nóng không.
        </p>
        <p>
          Bạn đang xem cách lưu <b>{like ? 'DB + LIKE' : 'trie có top-5 ở mỗi nút'}</b> với tiền tố <code>"{P}"</code>. Đổi trong Inputs.
        </p>
      </>
    ),
    log: log.app('đề bài: search autocomplete'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <>
          <p>
            Trả <b>tối đa 5 gợi ý</b> bắt đầu bằng tiền tố, xếp theo độ phổ biến. Chỉ khớp tiền tố (không sửa lỗi chính tả, không khớp giữa câu).
            Không hiện từ cấm hay nội dung vi phạm. Tiếng Việt: gõ có dấu hay không dấu đều ra cùng gợi ý.
          </p>
          <p>Ngoài phạm vi: cá nhân hoá theo lịch sử từng người, tìm kiếm thật sự sau khi bấm Enter (bài <a href="#/lesson/full-text-search">Full-text search</a>).</p>
        </>
      ),
      log: log.app('chức năng: top-5 theo tiền tố, lọc từ cấm'),
    },
    () => {
      s.req = 1;
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng: ~100 ms, và cũ một chút không sao',
      note: (
        <>
          <p>
            Gợi ý phải hiện trong khoảng <b>100 ms</b> sau khi ngừng gõ; chậm hơn thì người dùng đã gõ xong và gợi ý vô dụng. Hệ thống phải luôn
            sống, nhưng nếu chết thì ô tìm kiếm vẫn dùng được (chỉ không có gợi ý).
          </p>
          <p>
            Ngược lại, độ <b>tươi</b> không cần tức thì: thứ hạng cập nhật mỗi ngày là đủ. Đây là chìa khoá: được phép tính trước mọi thứ ở{' '}
            <b>offline</b>, đường online chỉ còn tra cứu.
          </p>
        </>
      ),
      log: log.app('phi chức năng: < 100ms, HA, độ tươi theo ngày'),
    },
    () => {
      s.req = 2;
      st('Nhanh khi đọc, chậm cũng được khi cập nhật → tính trước offline', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: `Ước lượng: mỗi phím một request = ${kq(E.naive)} req/s`,
      note: (
        <p>
          500 triệu lượt tìm/ngày, mỗi lượt gõ ~15 ký tự. Nếu mỗi phím gửi một request: ~{kq(E.naive)} req/s. Nhưng gõ "iphone" thì 5 request đầu
          ("i", "ip", "iph"…) gần như vô ích vì người dùng gõ nhanh hơn kết quả kịp về.
        </p>
      ),
      code: 'estimate:@naive',
      log: log.app(`naive ≈ ${kq(E.naive)} req/s`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 2;
    },
  );

  r.step(
    {
      title: `Debounce + cache: còn ~${kq(E.origin)} req/s tới server`,
      note: (
        <>
          <p>
            <b>Debounce</b> 150 ms (chỉ gửi khi người dùng ngừng gõ một chút) và bỏ qua tiền tố 1 ký tự: còn ~4 request mỗi lượt tìm, ~
            {kq(E.deb)} req/s. Tiền tố ngắn cực kỳ phổ biến ("ip", "ao"), nên một nửa trúng cache trình duyệt hoặc CDN: server chỉ còn ~
            {kq(E.origin)} req/s, đỉnh ~{kq(E.peak)} req/s.
          </p>
          <p>Bài học: tối ưu rẻ nhất nằm ở client và cache, trước khi đụng tới server.</p>
        </>
      ),
      code: 'estimate:@origin',
      log: log.ok(`debounce → ${kq(E.deb)}/s · cache → ${kq(E.origin)}/s`),
    },
    () => {
      s.est = 4;
    },
  );

  r.step(
    {
      title: `Ước lượng: trie ~${Math.round(E.ram / 1e9)} GB vừa RAM một máy`,
      note: (
        <>
          <p>
            Chỉ giữ truy vấn xuất hiện ≥ 20 lần/tuần (bỏ typo, chuỗi rác): ~10 triệu. Mỗi truy vấn ~20 ký tự, nhiều truy vấn chung tiền tố:
            ~100 triệu nút × ~100 byte ≈ <b>{Math.round(E.ram / 1e9)} GB</b>. Vừa RAM một máy, nên nhân bản vài chục bản để chịu tải; chia shard
            khi dữ liệu lớn thêm.
          </p>
          <p>Ngân sách 100 ms trừ mạng ~40 ms: server chỉ có vài ms. Không có chỗ cho một truy vấn quét hàng triệu dòng.</p>
        </>
      ),
      code: 'estimate:@trie',
      log: log.app(`trie ≈ ${Math.round(E.ram / 1e9)} GB, server < 10ms`),
    },
    () => {
      s.est = 6;
      st('Số liệu chỉ ra: dữ liệu nhỏ, đọc nhiều, cần O(độ dài tiền tố)', 'app');
    },
  );

  /* ================= 3. API ================= */
  r.step(
    {
      title: 'API: một endpoint GET, cache được',
      note: (
        <>
          <p>
            <code>GET /v1/suggest?q=ip</code> trả 5 chuỗi. Là <b>GET</b> và kết quả giống nhau cho mọi người (không cá nhân hoá), nên gắn{' '}
            <code>Cache-Control: public, max-age=3600</code>: CDN và trình duyệt giữ được (bài{' '}
            <a href="#/lesson/http-caching">HTTP caching</a>).
          </p>
          <p>Tham số được chuẩn hoá trước khi tra và trước khi làm khoá cache: chữ thường, bỏ dấu, gộp khoảng trắng.</p>
        </>
      ),
      code: 'client:@service',
      log: log.app('GET /v1/suggest?q= → Cache-Control: public, max-age=3600'),
    },
    () => {
      s.phase = 2;
      s.view = 'api';
      s.apiHl = 'api';
    },
  );

  r.step(
    {
      title: 'Dữ liệu: log → bảng tần suất → snapshot trie',
      note: (
        <p>
          Dữ liệu đi một chiều: <b>log tìm kiếm</b> (ghi mỗi lượt Enter) → gộp thành bảng <code>query_freq</code> theo tuần/ngày → build thành
          file <b>snapshot trie</b> có phiên bản trên S3. Online chỉ đọc snapshot; không có ghi nào trên đường nóng.
        </p>
      ),
      code: 'trie:@rebuild',
      log: log.app('search_log → query_freq → trie snapshot'),
    },
    () => {
      s.apiHl = 'data';
    },
  );

  /* ================= 4. Cấu trúc dữ liệu ================= */
  if (!like) {
    r.step(
      {
        title: 'Trie: mỗi tầng một ký tự',
        note: (
          <>
            <p>
              Trie (cây tiền tố) gộp các truy vấn chung tiền tố vào chung đường đi. Từ {CLEAN} truy vấn mẫu ({CHARS} ký tự) ta được{' '}
              <b>{NODE_COUNT} nút</b>. Hình vẽ cột thứ d là các con của nút ở tầng d−1; nút được tô là đường đi của <code>"{P}"</code>.
            </p>
          </>
        ),
        code: 'trie:@node',
        log: log.app(`trie mẫu: ${NODE_COUNT} nút từ ${CLEAN} truy vấn`),
      },
      () => {
        s.phase = 3;
        s.view = 'struct';
        s.structStep = 1;
        st(like ? 'Cách A: hỏi DB mỗi lần gõ' : 'Cách B: cấu trúc dữ liệu chuyên cho tiền tố', 'app');
      },
    );
    r.step(
      {
        title: `Tìm "${P}": đi xuống đúng ${P.length} bước`,
        note: (
          <p>
            Tra cứu chỉ đi theo từng ký tự: {P.length} lần tra bảng con. Không phụ thuộc có bao nhiêu truy vấn trong hệ thống, chỉ phụ thuộc độ dài
            tiền tố. Nhưng tới nút cuối rồi, muốn biết 5 từ phổ biến nhất bên dưới thì sao? Duyệt cả cây con của "i" là duyệt hàng triệu nút.
          </p>
        ),
        code: 'trie:@walk',
        log: log.app(`walk "${P}": ${P.length} bước`),
      },
      () => {
        s.structStep = 2;
      },
    );
    r.step(
      {
        title: 'Mẹo then chốt: mỗi nút giữ sẵn top-5',
        note: (
          <>
            <p>
              Khi build, mỗi truy vấn đi qua nút nào thì cập nhật <b>top-5 của nút đó</b>. Online, tới nút cuối là có ngay danh sách: không duyệt,
              không sắp xếp. Đổi lại tốn thêm bộ nhớ (5 con trỏ mỗi nút) và build lâu hơn: đánh đổi hoàn toàn hợp lý vì đọc nhiều hơn build hàng tỉ
              lần.
            </p>
            {P === 'ip' || P === 'may' ? (
              <p>
                Để ý: <code>{P === 'ip' ? 'iphone hack icloud' : 'may danh bac'}</code> có tần suất cao nhưng không có trong top-5, vì bị lọc{' '}
                <b>lúc build</b>. Ô thứ 5 được lấp bởi truy vấn kế tiếp.
              </p>
            ) : null}
          </>
        ),
        code: 'trie:@topk',
        log: log.ok(`top-5("${P}") = ${trieTop.join(' | ')}`),
      },
      () => {
        s.structStep = 3;
        s.result = trieTop;
        s.resultTone = 'ok';
      },
    );
    r.step(
      {
        title: 'Vì sao không dùng LIKE?',
        note: (
          <p>
            Câu SQL <code>WHERE query LIKE '{P}%' ORDER BY freq DESC LIMIT 5</code> dùng được index B-tree để tìm khoảng khớp, nhưng phải{' '}
            <b>đọc mọi dòng khớp rồi sắp xếp theo freq</b>. Mẫu ở đây có {L.byIndex.length} dòng khớp; ở quy mô thật, tiền tố 2 ký tự khớp hàng
            trăm nghìn dòng, mỗi phím gõ một lần sort. Chọn "DB + LIKE" trong Inputs để xem chi tiết.
          </p>
        ),
        code: 'trie:@sql',
        log: log.app(`LIKE '${P}%': ${L.byIndex.length} dòng khớp phải sort`),
      },
      () => {
        s.structStep = 4;
        st('Trie + top-k: O(độ dài tiền tố), không sort lúc đọc', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'Cách đơn giản: bảng query_freq + LIKE',
        note: (
          <>
            <p>
              Lưu <code>query_freq(query, freq)</code> trong SQL, index B-tree trên <code>query</code>. Mỗi lần gõ: <code>WHERE query LIKE '{P}%'
              ORDER BY freq DESC LIMIT 5</code>. Dễ làm, ai cũng hiểu, và với dữ liệu nhỏ thì chạy tốt.
            </p>
          </>
        ),
        code: 'trie:@sql',
        log: log.app(`SELECT … LIKE '${P}%' ORDER BY freq DESC LIMIT 5`),
      },
      () => {
        s.phase = 3;
        s.view = 'struct';
        s.structStep = 1;
        st(like ? 'Cách A: hỏi DB mỗi lần gõ' : 'Cách B: cấu trúc dữ liệu chuyên cho tiền tố', 'app');
      },
    );
    r.step(
      {
        title: `Index tìm khoảng khớp: ${L.byIndex.length} dòng`,
        note: (
          <p>
            Index B-tree sắp theo <code>query</code>, nên tìm được khoảng bắt đầu bằng <code>"{P}"</code> nhanh (bài{' '}
            <a href="#/lesson/indexing">Indexing</a>). Nhưng thứ tự trong index là <b>theo chữ cái</b>, không theo độ phổ biến: DB phải đọc{' '}
            <b>mọi</b> dòng trong khoảng ({L.byIndex.length} dòng ở mẫu này).
          </p>
        ),
        code: 'trie:@sqlexec',
        log: log.app(`range scan: ${L.byIndex.length} dòng theo thứ tự chữ cái`),
      },
      () => {
        s.structStep = 2;
      },
    );
    r.step(
      {
        title: 'Sắp xếp theo freq, lấy 5, rồi lọc từ cấm',
        note: (
          <>
            <p>
              Sort {L.byIndex.length} dòng theo freq, lấy 5. Ở quy mô thật, tiền tố 2 ký tự như "ip" khớp hàng trăm nghìn truy vấn: sort chừng đó{' '}
              <b>mỗi phím gõ</b>, ~{kq(E.origin)} lần/giây. Đó là lý do cách này không qua được ngân sách vài ms.
            </p>
            {bannedHit ? (
              <p>
                Thêm một lỗi tinh vi: bảng thô chứa cả từ cấm. Lọc <b>sau</b> LIMIT 5 thì chỉ còn {L.served.length} gợi ý. Muốn đủ 5 phải lấy dư
                (LIMIT 10) hoặc lọc ngay trong bảng.
              </p>
            ) : null}
          </>
        ),
        code: 'trie:@sqlfilter',
        log: bannedHit ? log.warn(`LIMIT 5 có từ cấm → chỉ còn ${L.served.length} gợi ý`) : log.app(`top-5 = ${L.served.join(' | ')}`),
      },
      () => {
        s.structStep = 3;
        s.result = L.served;
        s.resultTone = bannedHit ? 'danger' : 'kernel';
      },
    );
    r.step(
      {
        title: 'Cách tốt hơn: trie có top-5 ở mỗi nút',
        note: (
          <p>
            Trie tính trước top-5 cho mọi tiền tố lúc build; online chỉ đi xuống {P.length} bước và đọc danh sách có sẵn. Ta vẫn giữ phương án
            LIKE cho phần còn lại của bài để thấy nó chịu tải thế nào; chọn "Trie" trong Inputs để so sánh.
          </p>
        ),
        code: 'trie:@suggest',
        log: log.app(`trie: ${P.length} bước, không sort`),
      },
      () => {
        s.structStep = 4;
        st('LIKE: đọc + sort mọi dòng khớp mỗi phím gõ', 'danger');
      },
    );
  }

  /* ================= 5. Kiến trúc ================= */
  r.step(
    {
      title: 'Kiến trúc online: client → CDN → suggest service',
      note: (
        <p>
          Client debounce và cache theo tiền tố. CDN ở edge giữ response của các tiền tố phổ biến. Suggest service stateless: chuẩn hoá, chọn
          shard, lọc khẩn cấp, gắn header cache.
        </p>
      ),
      code: 'client:@handle',
      log: log.app('+ client, CDN, suggest service'),
    },
    () => {
      s.phase = 4;
      s.view = 'arch';
      s.shown = ['client', 'cdn', 'api'];
      s.hl = ['client', 'cdn', 'api'];
      s.result = [];
    },
  );

  r.step(
    {
      title: like ? 'Thêm DB query_freq (có replica đọc)' : 'Thêm trie server, shard theo tiền tố',
      note: like ? (
        <p>
          DB giữ bảng tần suất; thêm replica đọc để chia tải. Nhưng mỗi request vẫn là một range scan + sort, nên số replica cần tăng theo cả
          QPS lẫn độ "rộng" của tiền tố. Tiền tố ngắn là tệ nhất, và cũng là phổ biến nhất.
        </p>
      ) : (
        <>
          <p>
            Trie server nạp snapshot vào RAM. Chia shard theo <b>khoảng tiền tố</b>: mọi tiền tố của một từ nằm cùng shard với ký tự đầu. Không
            chia đều theo bảng chữ cái: "i" (iphone, ipad) nóng hơn cả "j–z" cộng lại, nên có shard riêng. Bản đồ shard được tính từ lưu lượng
            thật, không phải từ chữ cái.
          </p>
        </>
      ),
      code: 'client:@shard',
      log: log.app(like ? '+ DB query_freq + read replica' : '+ trie servers: s1 a–h · s2 i · s3 j–z'),
    },
    () => {
      s.shown.push('store');
      s.hl = ['api', 'store'];
      s.storeLines = like ? ['query_freq (B-tree trên query)', 'primary + 3 read replica'] : ['s1: a–h   ×3 bản', 's2: i     ×6 bản (nóng)', 's3: j–z   ×3 bản'];
    },
  );

  r.step(
    {
      title: 'Thêm pipeline offline: log → gộp → build → snapshot',
      note: (
        <>
          <p>
            Log tìm kiếm đi vào Kafka, job Spark gộp theo tuần (và theo ngày cho xu hướng), trie builder lọc từ cấm và tính top-5, ghi snapshot lên
            S3. Trie server tải snapshot mới và đổi nguyên khối.
          </p>
          <p>Hai đường không bao giờ chặn nhau: build chậm hay lỗi thì online vẫn phục vụ bằng snapshot cũ.</p>
        </>
      ),
      code: 'trie:@rebuildfn',
      log: log.app('+ log, aggregator, builder, snapshot'),
    },
    () => {
      s.shown.push('logs', 'agg', 'builder', 'snap');
      s.hl = ['logs', 'agg', 'builder', 'snap', 'store'];
      s.offline = { logs: ['Kafka: search_log'], agg: ['Spark: 7 ngày + 1 ngày'], builder: ['lọc + top-5'], snap: ['trie/2024-12-09.bin'] };
      st('Online chỉ đọc. Offline làm mọi việc nặng', 'ok');
    },
  );

  /* ================= 6. Gõ phím ================= */
  r.step(
    {
      title: `Người dùng gõ "${P}": ${nKeys} phím, debounce giữ lại`,
      note: (
        <>
          <p>
            Gõ {nKeys} phím trong chưa tới 1 giây. Mỗi phím hẹn giờ 150 ms và huỷ hẹn giờ trước đó; chỉ khi ngừng gõ 150 ms mới gửi. Kết quả:{' '}
            <b>1 request</b> cho <code>"{P}"</code> thay vì {nKeys}.
          </p>
          <p className="muted">
            Request cũ đang bay bị huỷ (AbortController trên trình duyệt; context, CancellationToken… ở client khác): không thì kết quả của "i" có thể về sau kết quả của "ip" và ghi đè lên.
          </p>
        </>
      ),
      code: 'client:@debounce',
      log: log.app(`${nKeys} phím → 1 request "${P}"`),
    },
    () => {
      s.phase = 5;
      s.hl = ['client'];
      s.typed = P;
      s.keys = nKeys;
      s.sent = 1;
      go('client', 'k', [{ text: 'q', tone: 'app' }, { text: P, tone: 'net' }], 'sau 150 ms');
      st('Debounce: chỉ gửi khi người dùng ngừng gõ', 'app');
    },
  );

  r.step(
    {
      title: 'Cache trình duyệt trượt → CDN trượt → về server',
      note: (
        <p>
          Lần đầu trong phiên nên cache trình duyệt trống. CDN edge cũng chưa có <code>/v1/suggest?q={P}</code> (giả sử vừa hết hạn). Request đi
          tiếp về region gần nhất. Đây là trường hợp đắt nhất; các bước sau sẽ thấy nó hiếm thế nào.
        </p>
      ),
      code: 'client:@cachehit,@fetch',
      log: log.net(`GET /v1/suggest?q=${P} · browser miss · CDN miss`),
    },
    () => {
      s.hl = ['client', 'cdn', 'api'];
      s.browser = 'miss';
      s.cdn = 'miss';
      go('api', 'k', [{ text: 'GET', tone: 'app' }, { text: `?q=${P}`, tone: 'net' }], 'CDN miss');
    },
  );

  r.step(
    {
      title: like ? `Truy vấn DB: quét ${L.byIndex.length} dòng, sort` : `Shard ${shard}: đi ${P.length} bước, đọc top-5`,
      note: like ? (
        <p>
          Suggest service gửi SQL tới một replica. Ở mẫu chỉ {L.byIndex.length} dòng, nhưng ở quy mô thật tiền tố "{P}" khớp hàng chục tới hàng
          trăm nghìn dòng: vài chục tới vài trăm ms, chưa kể lúc nhiều request cùng lúc tranh CPU. Đây là chỗ vỡ ngân sách 100 ms.
        </p>
      ) : (
        <p>
          Bản đồ shard chỉ <code>"{P}"</code> về <b>{shard}</b>. Trie server đi {P.length} bước trong RAM và trả top-5 có sẵn: dưới 1 ms. Phần lớn
          thời gian của cả request là mạng, không phải tra cứu.
        </p>
      ),
      code: like ? 'trie:@sql,@sqlfilter' : 'client:@shard,@block',
      log: like ? log.warn(`SQL: scan ${L.byIndex.length} + sort (~50–300 ms ở quy mô thật)`) : log.ok(`trie ${shard}: ${P.length} bước, < 1 ms`),
    },
    () => {
      s.hl = ['api', 'store'];
      s.storeHl = like ? 0 : P[0] === 'i' ? 1 : P[0] === 'a' ? 0 : 2;
      s.result = like ? L.limit5.map(([q]) => q) : trieTop;
      s.resultTone = like ? 'kernel' : 'ok';
      s.lat = [
        ['mạng', '~40 ms'],
        ['tra cứu', like ? '~50–300 ms' : '< 1 ms'],
      ];
      go('store', 'k', [{ text: like ? 'SQL' : 'trie', tone: like ? 'kernel' : 'dns' }, { text: P, tone: 'net' }], like ? 'scan + sort' : `${P.length} bước`);
    },
  );

  r.step(
    {
      title: 'Lọc khẩn cấp ở suggest service',
      note: like ? (
        <p>
          Blocklist ở suggest service loại {bannedHit ? <b>{L.limit5.filter(([q]) => isBanned(q)).map(([q]) => q).join(', ')}</b> : 'không gì (mẫu này sạch)'}
          . {bannedHit ? `Vì đã LIMIT 5 trước khi lọc, người dùng chỉ thấy ${L.served.length} gợi ý.` : ''} Với DB thô, lọc lúc đọc là lớp duy nhất;
          với trie, từ cấm đã bị loại lúc build, lớp này chỉ để chặn khẩn cấp những từ mới bị báo cáo.
        </p>
      ) : (
        <p>
          Từ cấm đã bị loại lúc build, nên danh sách sạch sẵn. Blocklist ở suggest service là lớp thứ hai cho trường hợp khẩn cấp: một từ vừa bị báo
          cáo sáng nay, không thể chờ tới lần build tuần sau. Đẩy vào blocklist là có hiệu lực trong vài giây (cộng thời gian hết hạn CDN, hoặc
          purge CDN).
        </p>
      ),
      code: 'client:@block',
      log: like && bannedHit ? log.warn(`lọc từ cấm → còn ${L.served.length}/5`) : log.ok('blocklist: không có gì để lọc'),
    },
    () => {
      s.hl = ['api'];
      s.result = result;
      s.resultTone = like && bannedHit ? 'danger' : 'ok';
      go('api', 'k', [{ text: 'filter', tone: 'danger' }, { text: `${result.length} gợi ý`, tone: 'ok' }]);
    },
  );

  r.step(
    {
      title: 'Trả về kèm Cache-Control: CDN và trình duyệt cùng giữ',
      note: (
        <p>
          Response nhỏ (~200 byte) đi qua CDN; CDN lưu lại 1 giờ, trình duyệt lưu trong phiên. Danh sách hiện ra dưới ô tìm kiếm. Tổng thời gian{' '}
          {like ? 'vượt ngân sách khi tải cao' : 'khoảng 40–50 ms, dư ngân sách'}.
        </p>
      ),
      code: 'client:@cachectl,@cacheset',
      log: log.ok(`200 [${result.length}] · Cache-Control: public, max-age=3600`),
    },
    () => {
      s.hl = ['api', 'cdn', 'client'];
      s.browser = `"${P}" đã lưu`;
      s.cdn = `"${P}" 1 giờ`;
      s.lat = [
        ['tra cứu', like ? '~50–300 ms' : '< 1 ms'],
        ['tổng', like ? '> 100 ms?' : '~45 ms'],
      ];
      go('client', 'k', [{ text: '200', tone: 'ok' }, { text: `${result.length} gợi ý`, tone: 'app' }], 'max-age=3600');
      st(like ? 'Chạy được, nhưng mỗi cache miss là một lần sort lớn' : 'Gợi ý hiện ra trong ~45 ms', like ? 'kernel' : 'ok');
    },
  );

  r.step(
    {
      title: 'Người khác gõ cùng tiền tố: CDN trả luôn',
      note: (
        <>
          <p>
            Hàng nghìn người cùng thành phố gõ <code>"{P}"</code> trong giờ tới: CDN edge trả ngay, không request nào về server. Người đầu tiên gõ
            backspace từ "{P}x" về "{P}" thì trình duyệt tự trả từ cache, không cả gọi mạng.
          </p>
          <p>
            Vì vậy ~50% request không bao giờ tới server, và tiền tố càng ngắn (càng đắt nếu tính bằng LIKE) thì càng hay trúng cache.
          </p>
        </>
      ),
      code: 'client:@cachehit',
      log: log.ok(`CDN hit "${P}" · browser hit khi backspace`),
    },
    () => {
      s.hl = ['client', 'cdn'];
      s.cdn = `"${P}" hit ✓`;
      s.browser = 'hit khi backspace';
      go('cdn', 'k2', [{ text: 'HIT', tone: 'ok' }, { text: `?q=${P}`, tone: 'net' }], 'người dùng khác');
      st('Cache ăn phần lớn tải: server chỉ thấy cache miss', 'ok');
    },
  );

  /* ================= 7. Cập nhật ================= */
  r.step(
    {
      title: 'Log: mỗi lượt tìm (Enter) được ghi lại',
      note: (
        <p>
          Chỉ ghi truy vấn <b>đã gửi</b> (Enter / bấm gợi ý), không ghi từng phím. Bỏ thông tin định danh (chỉ giữ hash người dùng để chống spam,
          vùng, thời gian). Đẩy vào Kafka; ~500 triệu dòng/ngày, vài chục GB.
        </p>
      ),
      code: 'trie:@rebuildfn',
      log: log.app('search_log → Kafka (~500 triệu/ngày)'),
    },
    () => {
      s.phase = 6;
      s.hl = ['api', 'logs'];
      s.offline.logs = ['Kafka: search_log', '~500 triệu/ngày'];
      go('logs', 'o', [{ text: 'log', tone: 'dns' }, { text: 'iphone 16', tone: 'app' }]);
      st('Cập nhật: đường offline, không ảnh hưởng đường đọc', 'app');
    },
  );

  r.step(
    {
      title: 'Gộp tuần + bù theo ngày cho xu hướng mới',
      note: (
        <>
          <p>
            Job gộp 7 ngày cho thứ hạng ổn định (không nhảy loạn theo từng giờ), bỏ truy vấn dưới 20 lần (typo, spam). Nhưng điện thoại mới ra mắt
            hôm nay ("iphone 16") chưa có trong số liệu tuần: job ngày cộng thêm số của hôm nay với trọng số cao hơn.
          </p>
          <p className="muted">
            Muốn xu hướng tính bằng phút (tin nóng) thì thêm một lớp nhỏ đếm theo cửa sổ trượt trong luồng, trộn vào lúc phục vụ. Phần lớn sản phẩm
            không cần.
          </p>
        </>
      ),
      code: 'trie:@merge',
      log: log.app('agg 7d (min 20) + 1d ×7 → "iphone 16" lên hạng'),
    },
    () => {
      s.hl = ['logs', 'agg'];
      s.offline.agg = ['7 ngày, min 20 lần', '+ hôm nay ×7', 'iphone 16: 0 → 10.5k'];
      go('agg', 'o', [{ text: 'freq', tone: 'dns' }, { text: '7d + 1d', tone: 'app' }]);
    },
  );

  r.step(
    {
      title: 'Build trie: lọc từ cấm, tính top-5, ghi snapshot',
      note: (
        <p>
          Builder đọc bảng tần suất, bỏ từ cấm (danh sách do đội nội dung duy trì + bộ lọc tự động), dựng trie với top-5 ở mỗi nút, tuần tự hoá
          thành file và ghi lên S3 kèm phiên bản. Mất vài chục phút cho 10 triệu truy vấn, không sao: nó chạy mỗi ngày một lần.
        </p>
      ),
      code: 'trie:@build,@upload',
      log: log.ok('build: 10 triệu truy vấn → trie/2024-12-10.bin'),
    },
    () => {
      s.hl = ['agg', 'builder', 'snap'];
      s.offline.builder = ['lọc từ cấm ✓', 'top-5 mỗi nút ✓'];
      s.offline.snap = ['trie/2024-12-09.bin', 'trie/2024-12-10.bin ✓'];
      go('snap', 'o', [{ text: 'snapshot', tone: 'dns' }, { text: '10.bin', tone: 'app' }]);
    },
  );

  r.step(
    {
      title: like ? 'Với DB: cập nhật bảng tần suất tại chỗ' : 'Trie server nạp bản mới, đổi nguyên khối',
      note: like ? (
        <p>
          Với cách LIKE, job ghi đè bảng <code>query_freq</code> (vài triệu UPDATE) ngay trên DB đang phục vụ đọc: dễ gây chậm, khoá, lag replica.
          Cách an toàn hơn là ghi vào bảng mới rồi đổi tên. Trie thì tránh hẳn vấn đề này vì snapshot là file bất biến.
        </p>
      ) : (
        <p>
          Mỗi trie server tải file mới vào bộ nhớ <b>bên cạnh</b> bản cũ, kiểm tra, rồi đổi con trỏ một lần (blue/green trong tiến trình). Không có
          lúc nào trie "nửa cũ nửa mới". Bản mới lỗi? Đổi con trỏ về file hôm qua. Các server đổi lần lượt, không cùng lúc.
        </p>
      ),
      code: 'trie:@upload',
      log: log.ok(like ? 'UPDATE query_freq (hoặc swap bảng)' : 'trie servers: load 10.bin → swap'),
    },
    () => {
      s.hl = ['snap', 'store'];
      s.storeLines = like
        ? ['query_freq ← ghi đè hằng ngày', 'primary + 3 read replica']
        : ['s1: a–h   ×3 · 10.bin', 's2: i     ×6 · 10.bin', 's3: j–z   ×3 · 10.bin'];
      s.storeHl = -1;
      go('store', 'o', [{ text: 'load', tone: 'dns' }, { text: '10.bin', tone: 'ok' }]);
      st('Bản mới có hiệu lực; CDN cập nhật dần khi hết max-age', 'ok');
    },
  );

  /* ================= 8. Scale ================= */
  r.step(
    {
      title: 'Đi sâu: điểm nghẽn và cách gỡ',
      note: (
        <ul>
          <li>
            <b>Shard lệch</b>: "i", "s", "a" nóng hơn nhiều chữ khác. Chia shard theo khoảng tiền tố dựa trên lưu lượng thật, nhân bản nhiều hơn cho
            shard nóng.
          </li>
          <li>
            <b>Trie quá lớn</b> (nhiều ngôn ngữ, nhiều quốc gia): mỗi locale một trie; nén trie (radix tree gộp chuỗi nút một con).
          </li>
          <li>
            <b>Cá nhân hoá</b>: trộn top-k chung (cache được) với vài gợi ý từ lịch sử của chính người dùng ở client hoặc một service riêng, để
            không phá cache CDN.
          </li>
          <li>
            <b>Tấn công đẩy từ khoá</b> (bot tìm một cụm hàng triệu lần): đếm theo người dùng duy nhất, rate limit (bài{' '}
            <a href="#/lesson/rate-limiter-design">Rate limiter</a>), duyệt tay truy vấn mới lên top.
          </li>
        </ul>
      ),
      log: log.app('deep dive: shard lệch, locale, cá nhân hoá, spam'),
    },
    () => {
      s.phase = 7;
      s.pkt = null;
      s.hl = ['store'];
      st('Mỗi điểm nghẽn một cách gỡ cụ thể', 'app');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Yêu cầu (top-5, ~100 ms, độ tươi theo ngày) → ước lượng ({kq(E.naive)} → {kq(E.origin)} req/s nhờ debounce + cache, trie ~
            {Math.round(E.ram / 1e9)} GB) → GET cache được → trie với top-5 ở mỗi nút → CDN + shard theo tiền tố → pipeline offline gộp tuần/ngày,
            lọc từ cấm, snapshot.
          </p>
          <p>
            Bạn đã xem <b>{like ? 'DB + LIKE' : 'trie'}</b> với tiền tố <code>"{P}"</code>: {result.length} gợi ý. Đổi Inputs để so sánh.
          </p>
        </>
      ),
      log: log.ok('thiết kế xong: search autocomplete'),
    },
    () => {
      s.hl = [];
      st(`Đang xem: ${like ? 'DB + LIKE' : 'trie'}, tiền tố "${P}". Đổi Inputs để so sánh`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const G: Record<Node, [number, number, number, number]> = {
  client: [15, 60, 120, 150],
  cdn: [155, 60, 110, 150],
  api: [285, 60, 150, 150],
  store: [455, 52, 290, 200],
  logs: [15, 320, 135, 135],
  agg: [170, 320, 160, 135],
  builder: [350, 320, 165, 135],
  snap: [535, 320, 210, 135],
};
const AT: Record<Node, [number, number]> = {
  client: [75, 190],
  cdn: [210, 190],
  api: [360, 190],
  store: [600, 232],
  logs: [82, 438],
  agg: [250, 438],
  builder: [432, 438],
  snap: [640, 438],
};
const WIRES: [Node, Node, [number, number], [number, number], Tone, boolean][] = [
  ['client', 'cdn', [135, 110], [155, 110], 'net', false],
  ['cdn', 'api', [265, 110], [285, 110], 'net', false],
  ['api', 'store', [435, 110], [455, 110], 'dns', false],
  ['api', 'logs', [330, 210], [100, 320], 'muted', true],
  ['logs', 'agg', [150, 385], [170, 385], 'muted', false],
  ['agg', 'builder', [330, 385], [350, 385], 'muted', false],
  ['builder', 'snap', [515, 385], [535, 385], 'muted', false],
  ['snap', 'store', [640, 320], [640, 252], 'dns', false],
];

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
          <b>Đề bài:</b> "Khi người dùng gõ vào ô tìm kiếm, hiện 5 gợi ý phổ biến nhất bắt đầu bằng phần đã gõ." Ví dụ gõ <code>ip</code> →
          iphone 15, iphone 15 pro max, …
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Top-5 theo độ phổ biến</li>
              <li>Khớp tiền tố</li>
              <li>Không hiện từ cấm</li>
              <li>Có dấu / không dấu như nhau</li>
              <li>Cập nhật theo xu hướng</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>~100 ms từ lúc ngừng gõ</li>
              <li>Luôn sống; chết thì ô tìm vẫn dùng được</li>
              <li>Độ tươi: theo ngày là đủ</li>
              <li>Chịu hàng chục nghìn req/s</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Sửa lỗi chính tả</li>
              <li>Cá nhân hoá sâu</li>
              <li>Trang kết quả tìm kiếm</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> bao nhiêu người dùng, bao nhiêu lượt tìm? gợi ý cần tươi tới mức nào (phút, giờ, ngày)? có cá nhân hoá
          không? nhiều ngôn ngữ không? ai quyết định từ nào bị cấm?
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
          <b>Giả định:</b> 50 triệu DAU · 10 lượt tìm/người/ngày · ~15 ký tự mỗi lượt · giữ 10 triệu truy vấn phổ biến
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 150 }}>Đại lượng</th>
              <th style={{ ...th, width: 250 }}>Phép tính</th>
              <th style={{ ...th, width: 190 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: i >= n - 2 && i < n ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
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
    </Html>
  );
}

function ApiView({ hl }: { hl: 'api' | 'data' }) {
  const pre: CSSProperties = { ...mono, whiteSpace: 'pre', lineHeight: 1.5, margin: '4px 0 0' };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div style={card('app', hl === 'api')}>
          <b>API</b>
          <div style={pre}>
            {`GET /v1/suggest?q=ip&locale=vi

200 OK
Cache-Control: public, max-age=3600
{ "q": "ip",
  "items": ["iphone 15", "iphone 15 pro max",
            "iphone 15 pro", "iphone 13",
            "ipad air"] }`}
          </div>
          <div style={{ marginTop: 10, fontSize: 14 }}>
            <b>q</b> được chuẩn hoá trước khi tra và làm khoá cache: chữ thường, bỏ dấu ("Áo Khoác" → "ao khoac"), gộp khoảng trắng.
          </div>
          <div style={{ marginTop: 8, fontSize: 14, color: 'var(--muted)' }}>Không cá nhân hoá → mọi người cùng một response → cache được ở CDN.</div>
        </div>
        <div style={card('kernel', hl === 'data')}>
          <b>Dữ liệu (một chiều)</b>
          <div style={pre}>
            {`search_log(ts, user_hash, query, region)
   │  Kafka, ~500 triệu dòng/ngày
   ▼
query_freq(query, window, count)
   │  gộp 7 ngày + 1 ngày, min 20 lần
   ▼
trie snapshot  s3://trie/2024-12-10.bin
   │  mỗi nút: children + top-5
   ▼
trie server (RAM), shard theo tiền tố`}
          </div>
          <div style={{ marginTop: 8, fontSize: 14, color: 'var(--muted)' }}>Đường đọc không ghi gì; mọi tính toán nằm ở offline.</div>
        </div>
      </div>
    </Html>
  );
}

/* --- Cấu trúc: trie hoặc bảng LIKE --- */
function TrieDiagram({ prefix, step }: { prefix: string; step: number }) {
  const path = pathOf(prefix);
  const cols: ReactNode[] = [];
  const X0 = 48;
  const DX = 54;
  const Y0 = 132;
  const DY = 40;
  cols.push(
    <g key="root">
      <circle cx={X0} cy={Y0} r={15} style={{ fill: 'var(--panel)', stroke: 'var(--c-dns)', strokeWidth: 2 }} />
      <text x={X0} y={Y0 + 4} textAnchor="middle" className="label" fontSize={11} style={{ fill: 'var(--c-dns)' }}>
        root
      </text>
    </g>,
  );
  let prevY = Y0;
  for (let d = 1; d < path.length; d++) {
    const parent = path[d - 1];
    const kids = [...parent.children.values()].sort((a, b) => bestOf(b) - bestOf(a));
    const onIdx = kids.indexOf(path[d]);
    let shown = kids.slice(0, 4);
    if (!shown.includes(path[d])) shown = [...kids.slice(0, 3), path[d]];
    const x = X0 + d * DX;
    const lit = step >= 2;
    shown.forEach((kid, i) => {
      const on = kid === path[d];
      const y = Y0 + i * DY;
      const py = prevY;
      cols.push(
        <g key={`${d}-${i}`}>
          <line
            x1={x - DX + 15}
            y1={py}
            x2={x - 15}
            y2={y}
            style={{ stroke: on && lit ? 'var(--c-ok)' : 'var(--line-2)', strokeWidth: on && lit ? 2.5 : 1.2 }}
          />
          <circle
            cx={x}
            cy={y}
            r={14}
            style={{
              fill: on && lit ? 'color-mix(in srgb, var(--c-ok) 25%, var(--panel))' : 'var(--panel)',
              stroke: on ? 'var(--c-ok)' : 'var(--line-2)',
              strokeWidth: on ? 2 : 1.2,
            }}
          />
          <text x={x} y={y + 5} textAnchor="middle" className="label mono" fontSize={13} style={{ fill: on ? 'var(--c-ok)' : 'var(--muted)' }}>
            {kid.ch === ' ' ? '␣' : kid.ch}
          </text>
        </g>,
      );
    });
    if (kids.length > shown.length) {
      cols.push(
        <text key={`more-${d}`} x={x} y={Y0 + shown.length * DY + 2} textAnchor="middle" className="label" fontSize={11} style={{ fill: 'var(--muted)' }}>
          +{kids.length - shown.length}
        </text>,
      );
    }
    void onIdx;
    prevY = Y0 + shown.indexOf(path[d]) * DY;
  }
  return <g>{cols}</g>;
}

function StructView({ s, like, prefix }: { s: S; like: boolean; prefix: Prefix }) {
  const path = pathOf(prefix);
  const end = path[path.length - 1];
  const L = likeRows(prefix);
  const step = s.structStep;
  const td: CSSProperties = { padding: '2px 6px', fontFamily: 'var(--mono)', fontSize: 11.5 };
  return (
    <>
      <Html x={15} y={50} w={600} h={44}>
        <div style={{ ...card(like ? 'kernel' : 'dns'), fontSize: 14, padding: '4px 12px' }}>
          {like ? (
            <>
              <b>query_freq</b> · <code>WHERE query LIKE '{prefix}%' ORDER BY freq DESC LIMIT 5</code>
            </>
          ) : (
            <>
              <b>Trie mẫu:</b> {NODE_COUNT} nút từ {CLEAN} truy vấn · đường đi của <code>"{prefix}"</code>
            </>
          )}
        </div>
      </Html>
      {!like && <TrieDiagram prefix={prefix} step={step} />}
      {like && (
        <Html x={15} y={104} w={600} h={300}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div style={{ ...card('kernel', step >= 2), padding: '4px 8px' }}>
              <b style={{ fontSize: 14 }}>1. Range scan theo index (chữ cái)</b>
              <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
                <tbody>
                  {L.byIndex.map(([q, f]) => (
                    <tr key={q} style={{ borderTop: '1px solid var(--line-2)' }}>
                      <td style={td}>{q}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{f}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ ...card('kernel', step >= 3), padding: '4px 8px' }}>
              <b style={{ fontSize: 14 }}>2. Sort theo freq, LIMIT 5</b>
              <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
                <tbody>
                  {L.byFreq.map(([q, f], i) => (
                    <tr
                      key={q}
                      style={{
                        borderTop: '1px solid var(--line-2)',
                        opacity: i < 5 ? 1 : 0.35,
                        color: i < 5 && isBanned(q) ? 'var(--c-danger)' : undefined,
                        textDecoration: i < 5 && isBanned(q) && step >= 3 ? 'line-through' : undefined,
                      }}
                    >
                      <td style={td}>{q}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{f}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Html>
      )}
      <Html x={625} y={50} w={320} h={300}>
        <div style={{ display: 'grid', gap: 8 }}>
          <MiniTable
            title={like ? `Kết quả trả về (${L.served.length})` : `top-5 lưu sẵn ở nút "${prefix}"`}
            tone={step >= 3 ? (like && L.served.length < 5 ? 'danger' : 'ok') : 'muted'}
            head={['#', 'truy vấn', 'freq']}
            rows={
              step >= 3
                ? like
                  ? L.served.map((q, i) => [String(i + 1), q, String(LOG.find((x) => x[0] === q)?.[1] ?? '')])
                  : end.top.map(([f, q], i) => [String(i + 1), q, String(f)])
                : []
            }
            empty={step >= 3 ? '(trống)' : '(chưa tra)'}
          />
          <MiniTable
            title="Chi phí mỗi lần gõ"
            tone={like ? 'kernel' : 'dns'}
            head={[]}
            rows={
              like
                ? [
                    ['đọc', `${L.byIndex.length} dòng (mẫu)`],
                    ['sort', `${L.byIndex.length} dòng`],
                    ['quy mô thật', '~10⁵ dòng / phím'],
                  ]
                : [
                    ['đi xuống', `${prefix.length} bước`],
                    ['sort lúc đọc', 'không'],
                    ['quy mô thật', `vẫn ${prefix.length} bước`],
                  ]
            }
          />
        </div>
      </Html>
      <Html x={15} y={360} w={930} h={100}>
        <div style={{ ...card('muted', step >= 4), fontSize: 14 }}>
          {like ? (
            <>
              <b>Vấn đề:</b> index sắp theo chữ cái, không theo độ phổ biến → phải đọc và sort mọi dòng khớp, mỗi phím gõ. Từ cấm nằm trong dữ
              liệu thô nên phải lọc lúc đọc. <b>Trie + top-k</b> chuyển toàn bộ việc này sang lúc build.
            </>
          ) : (
            <>
              <b>Đánh đổi:</b> mỗi nút tốn thêm 5 con trỏ, build lâu hơn, và không cập nhật tại chỗ được (build lại cả cây). Đổi lại, đọc là{' '}
              O(độ dài tiền tố), không sort, không phụ thuộc kích thước dữ liệu. Với đọc ≫ ghi, đây là đánh đổi đúng.
            </>
          )}
        </div>
      </Html>
    </>
  );
}

function SidePanel({ s }: { s: S }) {
  return (
    <Html x={760} y={52} w={185} h={408}>
      <div style={{ display: 'grid', gap: 8 }}>
        <MiniTable
          title="Bàn phím"
          tone="app"
          head={[]}
          rows={[
            ['đã gõ', s.typed ? `"${s.typed}"` : '—'],
            ['phím → request', `${s.keys} → ${s.sent}`],
          ]}
        />
        <MiniTable
          title="Cache & độ trễ"
          tone="net"
          head={[]}
          rows={[['browser', s.browser], ['CDN', s.cdn], ...s.lat]}
        />
        <MiniTable title="Gợi ý hiện ra" tone={s.resultTone} head={[]} rows={s.result.map((q) => [q])} empty="(chưa có)" />
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const like = String(inputs.ds ?? 'trie') === 'like';
  const rawP = String(inputs.prefix ?? 'ip');
  const P: Prefix = (PREFIXES as string[]).includes(rawP) ? (rawP as Prefix) : 'ip';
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
  const lines = (arr: string[], w: number, hh: number) => (
    <Html x={8} y={46} w={w} h={hh}>
      <div style={{ ...mono, fontSize: 11, lineHeight: 1.5 }}>
        {arr.map((t, i) => (
          <div key={i} style={{ whiteSpace: 'nowrap' }}>
            {t}
          </div>
        ))}
      </div>
    </Html>
  );

  return (
    <Stage label="Thiết kế gợi ý tìm kiếm">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'api' && <ApiView hl={s.apiHl} />}
      {s.view === 'struct' && <StructView s={s} like={like} prefix={P} />}
      {s.view === 'arch' && (
        <>
          {WIRES.map(([a, b, f, t, tone, dashed]) =>
            on(a) && on(b) ? <Wire key={a + b} from={f} to={t} tone={tone} dashed={dashed} arrow={b === 'store' && a === 'snap' ? 'end' : 'none'} active={h(a) && h(b)} /> : null,
          )}
          {box(
            'client',
            'Trình duyệt',
            'debounce 150 ms',
            'app',
            s.typed ? (
              <g>
                <rect x={10} y={52} width={100} height={26} rx={6} style={{ fill: 'var(--bg)', stroke: 'var(--c-app)' }} />
                <text x={16} y={70} className="label mono" fontSize={13}>
                  {s.typed}|
                </text>
              </g>
            ) : null,
          )}
          {box('cdn', 'CDN edge', 'max-age=3600', 'net', <Pill x={10} y={52} text={s.cdn === 'trống' ? 'trống' : s.cdn.replace(/"/g, '')} tone={s.cdn.includes('hit') ? 'ok' : s.cdn === 'miss' ? 'danger' : 'muted'} />)}
          {box('api', 'Suggest service', 'chuẩn hoá · shard · lọc', 'app')}
          {box(
            'store',
            like ? 'DB query_freq' : 'Trie servers',
            like ? 'LIKE + ORDER BY mỗi request' : 'RAM · shard theo khoảng tiền tố',
            like ? 'kernel' : 'dns',
            <Html x={8} y={46} w={274} h={148}>
              <div style={{ ...mono, fontSize: 11, lineHeight: 1.5 }}>
                {s.storeLines.map((t, i) => (
                  <div key={i} style={{ whiteSpace: 'nowrap', background: i === s.storeHl ? 'color-mix(in srgb, var(--c-ok) 22%, transparent)' : undefined }}>
                    {t}
                  </div>
                ))}
                {s.phase === 5 && s.result.length > 0 && (
                  <div style={{ marginTop: 6, borderTop: '1px dashed var(--line-2)', paddingTop: 4 }}>
                    {s.result.map((q, i) => (
                      <div key={q} style={{ whiteSpace: 'nowrap', color: isBanned(q) ? 'var(--c-danger)' : undefined }}>
                        {i + 1}. {q}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Html>,
          )}
          {box('logs', 'Search log', 'Kafka', 'muted', lines(s.offline.logs, 119, 80))}
          {box('agg', 'Aggregator', 'tuần + ngày', 'muted', lines(s.offline.agg, 144, 80))}
          {box('builder', 'Trie builder', 'lọc từ cấm · top-5', 'muted', lines(s.offline.builder, 149, 80))}
          {box('snap', 'Snapshot (S3)', 'file bất biến, có phiên bản', 'muted', lines(s.offline.snap, 194, 80))}
          {p && <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
          <SidePanel s={s} />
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
        Autocomplete (typeahead) trông nhỏ nhưng là bài kinh điển về <b>tính trước</b>: đường đọc phải cực nhanh, còn dữ liệu chỉ cần tươi theo
        ngày. Chốt với người phỏng vấn:
      </p>
      <ul>
        <li>
          <b>Chức năng</b>: top-5 theo độ phổ biến, khớp tiền tố, lọc từ cấm, chuẩn hoá có dấu/không dấu.
        </li>
        <li>
          <b>Phi chức năng</b>: ~100 ms từ lúc ngừng gõ; sẵn sàng cao nhưng hỏng thì chỉ mất gợi ý; độ tươi theo ngày.
        </li>
        <li>
          <b>Ngoài phạm vi</b>: sửa lỗi chính tả (fuzzy), cá nhân hoá sâu, trang kết quả tìm kiếm.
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
      <p>
        Hai kết luận: (1) client và cache cắt được phần lớn tải trước khi tới server; (2) dữ liệu đủ nhỏ để nằm trong RAM, nên cấu trúc dữ liệu
        trong bộ nhớ thắng DB.
      </p>

      <h2>3. API và dữ liệu</h2>
      <pre>
        <code>{`GET /v1/suggest?q=ip&locale=vi
→ 200 Cache-Control: public, max-age=3600
  { "q": "ip", "items": ["iphone 15", "iphone 15 pro max", "iphone 15 pro", "iphone 13", "ipad air"] }

search_log(ts, user_hash, query, region)  →  query_freq(query, window, count)  →  trie snapshot (S3)`}</code>
      </pre>

      <h2>4. Kiến trúc</h2>
      <p>
        <b>Online</b>: trình duyệt (debounce, cache theo tiền tố, huỷ request cũ) → <a href="#/lesson/cdn">CDN</a> → suggest service stateless
        (chuẩn hoá, chọn shard, blocklist khẩn cấp) → trie server (snapshot trong RAM, shard theo khoảng tiền tố, nhiều bản sao).{' '}
        <b>Offline</b>: search log → Kafka → job gộp tuần + ngày → trie builder (lọc từ cấm, top-k) → snapshot có phiên bản trên S3 → trie server
        nạp và đổi nguyên khối.
      </p>

      <h2>5. Đi sâu: cấu trúc dữ liệu</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>DB + LIKE 'p%'</th>
            <th>Trie + top-k mỗi nút</th>
            <th>Search engine (Elasticsearch completion)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đọc</td>
            <td>Range scan + sort mọi dòng khớp</td>
            <td>O(độ dài tiền tố), không sort</td>
            <td>FST trong RAM, nhanh</td>
          </tr>
          <tr>
            <td>Cập nhật</td>
            <td>Tại chỗ, dễ</td>
            <td>Build lại snapshot</td>
            <td>Reindex / segment merge</td>
          </tr>
          <tr>
            <td>Bộ nhớ</td>
            <td>Trên đĩa + buffer</td>
            <td>Nhiều (top-k ở mọi nút)</td>
            <td>Gọn (FST nén)</td>
          </tr>
          <tr>
            <td>Fuzzy / typo</td>
            <td>Không</td>
            <td>Không (cần thêm)</td>
            <td>Có sẵn</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>Dữ liệu nhỏ, ít tải</td>
            <td>Câu trả lời phỏng vấn, kiểm soát hoàn toàn</td>
            <td>Sản phẩm thật muốn đi nhanh</td>
          </tr>
        </tbody>
      </table>
      <p>
        Trie mẫu trong mô phỏng: {NODE_COUNT} nút từ {CLEAN} truy vấn. Mẹo then chốt là <b>lưu top-k ở mỗi nút</b> lúc build; không có nó, tra
        tiền tố "i" phải duyệt cả cây con hàng triệu nút. Xem thêm <a href="#/lesson/indexing">Indexing</a> (vì sao index B-tree không giúp
        ORDER BY freq) và <a href="#/lesson/full-text-search">Full-text search</a>.
      </p>

      <h2>6. Đi sâu: cập nhật và độ tươi</h2>
      <ul>
        <li>
          <b>Gộp 7 ngày</b> cho thứ hạng ổn định, bỏ truy vấn dưới ngưỡng (typo, spam, dữ liệu cá nhân lỡ gõ vào ô tìm kiếm).
        </li>
        <li>
          <b>Bù theo ngày</b> với trọng số cao hơn để xu hướng mới lên nhanh; xu hướng theo phút cần thêm lớp đếm trong luồng.
        </li>
        <li>
          <b>Snapshot bất biến</b>: nạp song song bản cũ, đổi con trỏ một lần, quay lui bằng cách trỏ về file cũ.
        </li>
        <li>
          <b>Lọc từ cấm hai lớp</b>: lúc build (chính) và blocklist lúc phục vụ (khẩn cấp). Lọc sau LIMIT thì thiếu gợi ý: lấy dư hoặc lọc trước.
        </li>
      </ul>

      <h2>7. Đánh đổi và điểm nghẽn</h2>
      <ul>
        <li>
          <b>Shard theo tiền tố</b> giữ mọi tiền tố của một từ cùng shard, nhưng lệch tải ("i" nóng): chia theo lưu lượng thật, nhân bản shard nóng.
          Chia theo hash của tiền tố thì đều hơn nhưng mỗi tiền tố một shard, vẫn chạy được vì mỗi request chỉ hỏi một tiền tố (bài{' '}
          <a href="#/lesson/sharding">Sharding</a>).
        </li>
        <li>
          <b>max-age dài</b>: ít tải hơn, nhưng từ vừa bị cấm còn sống trong CDN tới khi hết hạn → purge CDN khi chặn khẩn cấp.
        </li>
        <li>
          <b>Cá nhân hoá</b> phá cache CDN: tách phần chung (cache được) và phần riêng (trộn ở client).
        </li>
      </ul>

      <h2>Đơn giản hoá trong mô phỏng</h2>
      <ul>
        <li>{LOG.length} truy vấn mẫu không dấu, tần suất bịa cho dễ nhìn; hệ thống thật có hàng chục triệu truy vấn và chuẩn hoá Unicode.</li>
        <li>Sơ đồ trie chỉ vẽ tối đa 4 con mỗi tầng (cộng nút trên đường đi); "+n" là số con bị ẩn.</li>
        <li>Độ trễ SQL "~50–300 ms" là ước lượng định tính cho tiền tố ngắn trên bảng lớn, không phải số đo.</li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Có index thì LIKE 'ip%' nhanh."</b> Index giúp tìm khoảng khớp, không giúp lấy top theo freq: vẫn phải đọc và sort cả khoảng.
        </li>
        <li>
          <b>"Gợi ý phải realtime."</b> Hầu như không ai cần; theo ngày là đủ, và cho phép tính trước mọi thứ.
        </li>
        <li>
          <b>"Debounce là tối ưu phụ."</b> Nó cắt ~4 lần tải miễn phí; kèm huỷ request cũ để kết quả không về sai thứ tự.
        </li>
        <li>
          <b>"Ghi log từng phím để biết người dùng gõ gì."</b> Tốn gấp 15 lần và đầy truy vấn dở dang; chỉ ghi truy vấn đã gửi.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Vì sao LIKE + ORDER BY chậm: xem plan (PostgreSQL)
CREATE INDEX ON query_freq (query text_pattern_ops);
EXPLAIN ANALYZE SELECT query FROM query_freq
WHERE query LIKE 'ip%' ORDER BY freq DESC LIMIT 5;   -- Index Scan + Sort

# Xem trình duyệt có cache gợi ý không (DevTools → Network)
curl -sI "https://shop.vn/v1/suggest?q=ip" | grep -i -E "cache-control|age|x-cache"`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/http-caching">HTTP caching</a>, <a href="#/lesson/redis-cache">Redis cache</a>,{' '}
        <a href="#/lesson/kafka">Kafka</a>, <a href="#/lesson/news-feed">News feed</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'search-autocomplete',
  section: 'design',
  level: 'Senior',
  order: 767,
  title: 'System design: gợi ý tìm kiếm',
  short: 'Autocomplete',
  summary: 'Trả gợi ý trong vài ms khi người dùng gõ: trie, top-k theo tần suất, cache và cập nhật định kỳ.',
  code: [
    { name: 'estimate', lang: 'go', source: '', variants: EST, caption: 'Ước lượng QPS, kích thước trie' },
    { name: 'trie', lang: 'go', source: '', variants: TRIE, caption: 'Build trie offline, tra cứu, cách LIKE' },
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Debounce, cache, suggest service' },
  ],
  inputs: [
    {
      key: 'ds',
      label: 'Cấu trúc dữ liệu',
      type: 'select',
      options: [
        { value: 'trie', label: 'Trie + top-5 mỗi nút' },
        { value: 'like', label: 'DB + LIKE prefix%' },
      ],
    },
    {
      key: 'prefix',
      label: 'Tiền tố người dùng gõ',
      type: 'select',
      options: PREFIXES.map((p) => ({ value: p, label: `"${p}"` })),
    },
  ],
  defaults: { ds: 'trie', prefix: 'ip' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Trình duyệt / suggest service' },
    { tone: 'net', label: 'CDN / cache' },
    { tone: 'dns', label: 'Trie server / bước hiện tại' },
    { tone: 'kernel', label: 'DB (cách LIKE)' },
    { tone: 'ok', label: 'Đường đi trong trie / kết quả' },
    { tone: 'danger', label: 'Từ cấm / cache miss / chậm' },
  ],
};

export default lesson;
