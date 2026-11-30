import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Slots, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */

const EST: CodeFile['variants'] = {
  go: {
    file: 'estimate.go',
    source: `// estimate.go: ước lượng cho news feed
package main

import "fmt"

func main() {
	const dau = 100e6                             // 100 triệu người dùng/ngày «read»
	const viewsPerUser = 10                       // mở bảng tin 10 lần/ngày «read»
	feedQPS := dau * viewsPerUser / 86_400.0      // ≈ 11,600 lượt đọc feed/s «read»
	peakFeedQPS := feedQPS * 3                    // ≈ 35,000/s «read»

	postsPerDay := dau * 0.1                      // 10% người dùng đăng 1 bài/ngày «write»
	postQPS := postsPerDay / 86_400               // ≈ 116 bài/s «write»
	const avgFollowers = 200 «write»
	fanoutWrites := postQPS * avgFollowers        // ≈ 23,000 lần ghi feed/s «write»

	const celebFollowers = 10e6 «celeb»
	const fanoutCapacity = 100_000                // cả cụm worker ghi ~100k/s «celeb»
	celebDelay := celebFollowers / fanoutCapacity // ≈ 100 s cho MỘT bài «celeb»

	const feedLen, bytesPerEntry = 200, 20        // chỉ lưu post_id + score «mem»
	feedCache := dau * feedLen * bytesPerEntry    // ≈ 400 GB RAM «mem»
	postStorageDay := postsPerDay * 1_000         // ≈ 10 GB/ngày (ảnh để ở object store) «mem»
	fmt.Println(peakFeedQPS, fanoutWrites, celebDelay, feedCache, postStorageDay)
}
`,
  },
  node: {
    file: 'estimate.ts',
    source: `// estimate.ts: ước lượng cho news feed
const dau = 100_000_000;                          // 100 triệu người dùng/ngày «read»
const viewsPerUser = 10;                          // mở bảng tin 10 lần/ngày «read»
const feedQps = (dau * viewsPerUser) / 86_400;    // ≈ 11,600 lượt đọc feed/s «read»
const peakFeedQps = feedQps * 3;                  // ≈ 35,000/s «read»

const postsPerDay = dau * 0.1;                    // 10% người dùng đăng 1 bài/ngày «write»
const postQps = postsPerDay / 86_400;             // ≈ 116 bài/s «write»
const avgFollowers = 200; «write»
const fanoutWrites = postQps * avgFollowers;      // ≈ 23,000 lần ghi feed/s «write»

const celebFollowers = 10_000_000; «celeb»
const fanoutCapacity = 100_000;                   // cả cụm worker ghi ~100k/s «celeb»
const celebDelay = celebFollowers / fanoutCapacity; // ≈ 100 s cho MỘT bài «celeb»

const [feedLen, bytesPerEntry] = [200, 20];       // chỉ lưu post_id + score «mem»
const feedCache = dau * feedLen * bytesPerEntry;  // ≈ 400 GB RAM «mem»
const postStorageDay = postsPerDay * 1_000;       // ≈ 10 GB/ngày (ảnh để ở object store) «mem»
console.log({ peakFeedQps, fanoutWrites, celebDelay, feedCache, postStorageDay });
`,
  },
  java: {
    file: 'Estimate.java',
    source: `// Estimate.java: ước lượng cho news feed
public class Estimate {
  public static void main(String[] args) {
    double dau = 100_000_000;                       // 100 triệu người dùng/ngày «read»
    double viewsPerUser = 10;                       // mở bảng tin 10 lần/ngày «read»
    double feedQps = dau * viewsPerUser / 86_400;   // ≈ 11,600 lượt đọc feed/s «read»
    double peakFeedQps = feedQps * 3;               // ≈ 35,000/s «read»

    double postsPerDay = dau * 0.1;                 // 10% người dùng đăng 1 bài/ngày «write»
    double postQps = postsPerDay / 86_400;          // ≈ 116 bài/s «write»
    double avgFollowers = 200; «write»
    double fanoutWrites = postQps * avgFollowers;   // ≈ 23,000 lần ghi feed/s «write»

    double celebFollowers = 10_000_000; «celeb»
    double fanoutCapacity = 100_000;                // cả cụm worker ghi ~100k/s «celeb»
    double celebDelay = celebFollowers / fanoutCapacity; // ≈ 100 s cho MỘT bài «celeb»

    int feedLen = 200, bytesPerEntry = 20;          // chỉ lưu post_id + score «mem»
    double feedCache = dau * feedLen * bytesPerEntry; // ≈ 400 GB RAM «mem»
    double postStorageDay = postsPerDay * 1_000;    // ≈ 10 GB/ngày (ảnh để ở object store) «mem»
    System.out.printf("%.0f %.0f %.0f %.1e %.1e%n", peakFeedQps, fanoutWrites, celebDelay, feedCache, postStorageDay);
  }
}
`,
  },
  csharp: {
    file: 'Estimate.cs',
    source: `// Estimate.cs: ước lượng cho news feed
double dau = 100_000_000;                         // 100 triệu người dùng/ngày «read»
double viewsPerUser = 10;                         // mở bảng tin 10 lần/ngày «read»
double feedQps = dau * viewsPerUser / 86_400;     // ≈ 11,600 lượt đọc feed/s «read»
double peakFeedQps = feedQps * 3;                 // ≈ 35,000/s «read»

double postsPerDay = dau * 0.1;                   // 10% người dùng đăng 1 bài/ngày «write»
double postQps = postsPerDay / 86_400;            // ≈ 116 bài/s «write»
double avgFollowers = 200; «write»
double fanoutWrites = postQps * avgFollowers;     // ≈ 23,000 lần ghi feed/s «write»

double celebFollowers = 10_000_000; «celeb»
double fanoutCapacity = 100_000;                  // cả cụm worker ghi ~100k/s «celeb»
double celebDelay = celebFollowers / fanoutCapacity; // ≈ 100 s cho MỘT bài «celeb»

var (feedLen, bytesPerEntry) = (200, 20);         // chỉ lưu post_id + score «mem»
double feedCache = dau * feedLen * bytesPerEntry; // ≈ 400 GB RAM «mem»
double postStorageDay = postsPerDay * 1_000;      // ≈ 10 GB/ngày (ảnh để ở object store) «mem»
Console.WriteLine($"{peakFeedQps:N0}/s, {fanoutWrites:N0} ghi/s, {celebDelay} s, {feedCache:E1} B, {postStorageDay:E1} B");
`,
  },
  rust: {
    file: 'estimate.rs',
    source: `// estimate.rs: ước lượng cho news feed
fn main() {
    let dau = 100_000_000f64;                       // 100 triệu người dùng/ngày «read»
    let views_per_user = 10.0;                      // mở bảng tin 10 lần/ngày «read»
    let feed_qps = dau * views_per_user / 86_400.0; // ≈ 11,600 lượt đọc feed/s «read»
    let peak_feed_qps = feed_qps * 3.0;             // ≈ 35,000/s «read»

    let posts_per_day = dau * 0.1;                  // 10% người dùng đăng 1 bài/ngày «write»
    let post_qps = posts_per_day / 86_400.0;        // ≈ 116 bài/s «write»
    let avg_followers = 200.0; «write»
    let fanout_writes = post_qps * avg_followers;   // ≈ 23,000 lần ghi feed/s «write»

    let celeb_followers = 10_000_000.0; «celeb»
    let fanout_capacity = 100_000.0;                // cả cụm worker ghi ~100k/s «celeb»
    let celeb_delay = celeb_followers / fanout_capacity; // ≈ 100 s cho MỘT bài «celeb»

    let (feed_len, bytes_per_entry) = (200.0, 20.0); // chỉ lưu post_id + score «mem»
    let feed_cache = dau * feed_len * bytes_per_entry; // ≈ 400 GB RAM «mem»
    let post_storage_day = posts_per_day * 1_000.0; // ≈ 10 GB/ngày (ảnh để ở object store) «mem»
    println!("{peak_feed_qps:.0} {fanout_writes:.0} {celeb_delay:.0} {feed_cache:.1e} {post_storage_day:.1e}");
}
`,
  },
};

const API_TXT = `# ---------- API ----------
POST /v1/posts                          đăng bài
  body { "text": "...", "media_ids": ["m1"] }
  201  { "id": "907", "created_at": "..." }

GET /v1/feed?limit=20&cursor=<post_id>  bảng tin của tôi
  200  { "items": [{ "id", "author", "text", ... }], "next_cursor": "805" }

POST   /v1/users/{id}/follow            theo dõi
DELETE /v1/users/{id}/follow            bỏ theo dõi

# ---------- Dữ liệu ----------
posts(id BIGINT PRIMARY KEY,            -- Snowflake: tăng theo thời gian
      author_id BIGINT, text TEXT, media JSONB, created_at TIMESTAMP)
  INDEX (author_id, id DESC)            -- "bài mới nhất của X" (cho pull)

follows(follower_id BIGINT, followee_id BIGINT, created_at TIMESTAMP,
        PRIMARY KEY (follower_id, followee_id))
  INDEX (followee_id)                   -- "ai đang theo dõi X" (cho fan-out)

# Feed cache (Redis): feed:{user_id} = ZSET { member: post_id, score: post_id }
#   chỉ lưu ID; nội dung bài lấy từ post cache lúc đọc (hydrate)
`;

const FEED: CodeFile['variants'] = {
  go: {
    file: 'feed.go',
    source: `// feed.go: đã đơn giản hoá (go-redis + kafka-go)
const celeb = 100_000 // ngưỡng "người nổi tiếng"

// POST /v1/posts
func (s *Svc) CreatePost(ctx context.Context, userID int64, body string) (*Post, error) { «create,createfn»
	post := &Post{ID: snowflake.Next(), UserID: userID, Body: body} «create,save»
	if err := s.postDB.Insert(ctx, post); err != nil { // nguồn sự thật «create,save»
		return nil, err
	}
	s.postCache.Set(ctx, post.ID, post) «create,save»
	if strategy == "pull" {
		return post, nil // xong, không fan-out «nofan»
	}
	author, _ := s.graph.Stats(ctx, userID) «celeb»
	if strategy == "hybrid" && author.Followers >= celeb { «celeb»
		return post, nil
	}
	ev, _ := json.Marshal(PostCreated{PostID: post.ID, UserID: userID}) «publish»
	err := s.kafka.WriteMessages(ctx, kafka.Message{Topic: "post_created", Value: ev}) «publish»
	return post, err // 201 ngay, fan-out chạy sau «publish»
}

// fanout-worker: fan-out on write «worker»
func (s *Svc) FanoutWorker(ctx context.Context, r *kafka.Reader) { «worker»
	for m, err := r.ReadMessage(ctx); err == nil; m, err = r.ReadMessage(ctx) {
		var ev PostCreated
		json.Unmarshal(m.Value, &ev)
		for ids := range s.graph.Followers(ctx, ev.UserID, 1000) { // từng trang 1000 người «page»
			pipe := s.rdb.Pipeline() «pipe»
			for _, f := range ids { «pipe»
				key := fmt.Sprint("feed:", f) «pipe»
				pipe.ZAdd(ctx, key, redis.Z{Score: float64(ev.PostID), Member: ev.PostID}) // score = id ~ thời gian «pipe,zadd»
				pipe.ZRemRangeByRank(ctx, key, 0, -201) // giữ 200 bài mới nhất «pipe»
			}
			pipe.Exec(ctx) // 1 round-trip / 1000 người «pipe»
		}
	}
}

// GET /v1/feed
func (s *Svc) GetFeed(ctx context.Context, userID int64, cursor string, limit int) (*Page, error) { «getfeed»
	var ids []string
	if strategy == "pull" { // fan-out on read
		followees, _ := s.graph.Following(ctx, userID) // ~180 người «followees»
		lists := parallel(followees, func(u int64) []string { // errgroup «fanread»
			return s.postDB.RecentByUser(ctx, u, cursor, limit) // 180 truy vấn! «fanread»
		}) «fanread»
		ids = mergeKSorted(lists, limit) // heap, O(n log k) «merge»
	} else {
		ids = s.rdb.ZRevRangeByScore(ctx, fmt.Sprint("feed:", userID), &redis.ZRangeBy{ «zrange»
			Max: "(" + cursor, Min: "-inf", Count: int64(limit)}).Val() // 1 lệnh, ~1 ms «zrange,cursor»
		if strategy == "hybrid" { «hybrid»
			celebs, _ := s.graph.CelebsFollowedBy(ctx, userID) // vài người «hybrid»
			extra := parallel(celebs, func(c int64) []string { return s.postCache.RecentByUser(ctx, c, cursor, limit) }) «hybrid»
			ids = mergeKSorted(append(extra, ids), limit) «hybrid»
		}
	}
	posts, err := s.postCache.MGet(ctx, ids) // hydrate: ID → nội dung «hydrate»
	return &Page{Items: rank(posts, userID), NextCursor: last(ids)}, err «hydrate,rank»
}
`,
  },
  node: {
    file: 'feed.ts',
    source: `// feed.ts: đã đơn giản hoá (ioredis + kafkajs)
const CELEB = 100_000;                          // ngưỡng "người nổi tiếng"

export async function createPost(userId: string, body: PostBody) { // POST /v1/posts «create,createfn»
  const post = { id: snowflake(), userId, body }; «create,save»
  await postDb.insert(post);                    // nguồn sự thật «create,save»
  await postCache.set(post.id, post); «create,save»
  if (STRATEGY === "pull") return post;         // xong, không fan-out «nofan»
  const author = await graph.stats(userId); «celeb»
  if (STRATEGY === "hybrid" && author.followers >= CELEB) return post; «celeb»
  const value = JSON.stringify({ postId: post.id, userId }); «publish»
  await producer.send({ topic: "post_created", messages: [{ value }] }); «publish»
  return post;                                  // 201 ngay, fan-out chạy sau «publish»
}

// fanout-worker.ts: fan-out on write «worker»
await consumer.run({ eachMessage: async ({ message }) => { «worker»
  const ev = JSON.parse(message.value!.toString());
  for await (const ids of graph.followers(ev.userId, { page: 1000 })) { «page»
    const pipe = redis.pipeline(); «pipe»
    for (const f of ids) { «pipe»
      pipe.zadd("feed:" + f, ev.postId, ev.postId); // score = id ~ thời gian «pipe,zadd»
      pipe.zremrangebyrank("feed:" + f, 0, -201);   // giữ 200 bài mới nhất «pipe»
    }
    await pipe.exec();                              // 1 round-trip / 1000 người «pipe»
  }
} });

export async function getFeed(userId: string, cursor = "+inf", limit = 20) { // GET /v1/feed «getfeed»
  let ids: string[];
  if (STRATEGY === "pull") {                    // fan-out on read
    const followees = await graph.following(userId);          // ~180 người «followees»
    const lists = await Promise.all(followees.map((u) => «fanread»
      postDb.recentByUser(u, { before: cursor, limit })));     // 180 truy vấn! «fanread»
    ids = mergeKSorted(lists, limit);           // heap, O(n log k) «merge»
  } else {
    ids = await redis.zrevrangebyscore("feed:" + userId, «zrange»
      "(" + cursor, "-inf", "LIMIT", 0, limit); // 1 lệnh, ~1 ms «zrange,cursor»
    if (STRATEGY === "hybrid") { «hybrid»
      const celebs = await graph.celebsFollowedBy(userId);    // vài người «hybrid»
      const extra = await Promise.all(celebs.map((c) => «hybrid»
        postCache.recentByUser(c, { before: cursor, limit }))); «hybrid»
      ids = mergeKSorted([ids, ...extra], limit); «hybrid»
    }
  }
  const posts = await postCache.mget(ids);      // hydrate: ID → nội dung «hydrate»
  return { items: rank(posts, userId), next_cursor: ids.at(-1) }; «hydrate,rank»
}
`,
  },
  java: {
    file: 'FeedService.java',
    source: `// FeedService.java: đã đơn giản hoá (Spring Data Redis + spring-kafka)
static final long CELEB = 100_000;              // ngưỡng "người nổi tiếng"

// POST /v1/posts
Post createPost(long userId, PostBody body) { «create,createfn»
  Post post = new Post(snowflake.nextId(), userId, body); «create,save»
  postRepo.save(post);                          // nguồn sự thật «create,save»
  postCache.put(post.id(), post); «create,save»
  if (strategy == Strategy.PULL) return post;   // xong, không fan-out «nofan»
  AuthorStats author = graph.stats(userId); «celeb»
  if (strategy == Strategy.HYBRID && author.followers() >= CELEB) return post; «celeb»
  kafka.send("post_created", new PostCreated(post.id(), userId)); «publish»
  return post;                                  // 201 ngay, fan-out chạy sau «publish»
}

// fan-out on write «worker»
@KafkaListener(topics = "post_created") «worker»
void fanout(PostCreated ev) {
  for (List<Long> ids : graph.followers(ev.userId(), 1000)) { // từng trang 1000 người «page»
    redis.executePipelined((RedisCallback<Object>) conn -> { «pipe»
      for (long f : ids) { «pipe»
        byte[] key = ("feed:" + f).getBytes(); «pipe»
        conn.zSetCommands().zAdd(key, ev.postId(), String.valueOf(ev.postId()).getBytes()); // score = id ~ thời gian «pipe,zadd»
        conn.zSetCommands().zRemRange(key, 0, -201); // giữ 200 bài mới nhất «pipe»
      }
      return null;
    });                                         // 1 round-trip / 1000 người «pipe»
  }
}

// GET /v1/feed
FeedPage getFeed(long userId, double cursor, int limit) { «getfeed»
  List<Long> ids;
  if (strategy == Strategy.PULL) {              // fan-out on read
    List<Long> followees = graph.following(userId);         // ~180 người «followees»
    List<List<Long>> lists = followees.parallelStream() «fanread»
        .map(u -> postRepo.recentByUser(u, cursor, limit)).toList(); // 180 truy vấn! «fanread»
    ids = mergeKSorted(lists, limit);           // heap, O(n log k) «merge»
  } else {
    ids = redis.opsForZSet().reverseRangeByScore("feed:" + userId, «zrange»
            Double.NEGATIVE_INFINITY, cursor - 1, 0, limit) // "(cursor": bỏ chính cursor, 1 lệnh ~1 ms «zrange,cursor»
        .stream().map(Long::valueOf).toList(); «zrange»
    if (strategy == Strategy.HYBRID) { «hybrid»
      List<List<Long>> lists = new ArrayList<>(List.of(ids)); «hybrid»
      for (long c : graph.celebsFollowedBy(userId))             // vài người «hybrid»
        lists.add(postCache.recentByUser(c, cursor, limit)); «hybrid»
      ids = mergeKSorted(lists, limit); «hybrid»
    }
  }
  List<Post> posts = postCache.multiGet(ids);   // hydrate: ID → nội dung «hydrate»
  return new FeedPage(rank(posts, userId), ids.isEmpty() ? null : ids.getLast()); «hydrate,rank»
}
`,
  },
  csharp: {
    file: 'FeedService.cs',
    source: `// FeedService.cs: đã đơn giản hoá (StackExchange.Redis + Confluent.Kafka)
const long Celeb = 100_000;                     // ngưỡng "người nổi tiếng"

// POST /v1/posts
async Task<Post> CreatePostAsync(long userId, PostBody body) «create,createfn»
{
    var post = new Post(Snowflake.Next(), userId, body); «create,save»
    await postDb.InsertAsync(post);             // nguồn sự thật «create,save»
    await postCache.SetAsync(post.Id, post); «create,save»
    if (strategy == Strategy.Pull) return post; // xong, không fan-out «nofan»
    var author = await graph.StatsAsync(userId); «celeb»
    if (strategy == Strategy.Hybrid && author.Followers >= Celeb) return post; «celeb»
    var ev = JsonSerializer.Serialize(new PostCreated(post.Id, userId)); «publish»
    await producer.ProduceAsync("post_created", new Message<Null, string> { Value = ev }); «publish»
    return post;                                // 201 ngay, fan-out chạy sau «publish»
}

// fanout-worker (BackgroundService): fan-out on write «worker»
while (!ct.IsCancellationRequested) «worker»
{
    var ev = JsonSerializer.Deserialize<PostCreated>(consumer.Consume(ct).Message.Value)!;
    await foreach (var ids in graph.FollowersAsync(ev.UserId, pageSize: 1000)) // từng trang 1000 người «page»
    {
        var batch = db.CreateBatch(); «pipe»
        var tasks = ids.SelectMany(f => new Task[] { «pipe»
            batch.SortedSetAddAsync($"feed:{f}", ev.PostId, ev.PostId),     // score = id ~ thời gian «pipe,zadd»
            batch.SortedSetRemoveRangeByRankAsync($"feed:{f}", 0, -201),    // giữ 200 bài mới nhất «pipe»
        }).ToList(); «pipe»
        batch.Execute();                        // 1 round-trip / 1000 người «pipe»
        await Task.WhenAll(tasks); «pipe»
    }
}

// GET /v1/feed
async Task<FeedPage> GetFeedAsync(long userId, double cursor = double.PositiveInfinity, int limit = 20) «getfeed»
{
    List<long> ids;
    if (strategy == Strategy.Pull)              // fan-out on read
    {
        var followees = await graph.FollowingAsync(userId);        // ~180 người «followees»
        var lists = await Task.WhenAll(followees.Select(u => «fanread»
            postDb.RecentByUserAsync(u, cursor, limit)));           // 180 truy vấn! «fanread»
        ids = MergeKSorted(lists, limit);       // heap, O(n log k) «merge»
    }
    else
    {
        var vals = await db.SortedSetRangeByScoreAsync($"feed:{userId}", «zrange»
            stop: cursor, exclude: Exclude.Stop, order: Order.Descending, take: limit); // "(cursor", 1 lệnh ~1 ms «zrange,cursor»
        ids = vals.Select(v => (long)v).ToList(); «zrange»
        if (strategy == Strategy.Hybrid) «hybrid»
        {
            var celebs = await graph.CelebsFollowedByAsync(userId); // vài người «hybrid»
            var extra = await Task.WhenAll(celebs.Select(c => postCache.RecentByUserAsync(c, cursor, limit))); «hybrid»
            ids = MergeKSorted([ids, .. extra], limit); «hybrid»
        }
    }
    var posts = await postCache.MGetAsync(ids); // hydrate: ID → nội dung «hydrate»
    return new FeedPage(Rank(posts, userId), ids.LastOrDefault()); «hydrate,rank»
}
`,
  },
  rust: {
    file: 'feed.rs',
    source: `// feed.rs: đã đơn giản hoá (redis-rs + rdkafka)
const CELEB: u64 = 100_000;                     // ngưỡng "người nổi tiếng"

// POST /v1/posts
async fn create_post(s: &Svc, user_id: i64, body: PostBody) -> Result<Post> { «create,createfn»
    let post = Post { id: snowflake::next(), user_id, body }; «create,save»
    s.post_db.insert(&post).await?;             // nguồn sự thật «create,save»
    s.post_cache.set(post.id, &post).await?; «create,save»
    if s.strategy == Strategy::Pull { return Ok(post); } // xong, không fan-out «nofan»
    let author = s.graph.stats(user_id).await?; «celeb»
    if s.strategy == Strategy::Hybrid && author.followers >= CELEB { return Ok(post); } «celeb»
    let ev = serde_json::to_string(&PostCreated { post_id: post.id, user_id })?; «publish»
    s.producer.send(FutureRecord::<(), _>::to("post_created").payload(&ev), Timeout::Never).await.map_err(|(e, _)| e)?; «publish»
    Ok(post)                                    // 201 ngay, fan-out chạy sau «publish»
}

// fanout-worker: fan-out on write «worker»
async fn fanout_worker(s: Svc, consumer: StreamConsumer) -> Result<()> { «worker»
    loop {
        let msg = consumer.recv().await?;
        let ev: PostCreated = serde_json::from_slice(msg.payload().unwrap_or_default())?;
        let mut pages = s.graph.followers(ev.user_id, 1000);
        while let Some(ids) = pages.try_next().await? { // từng trang 1000 người «page»
            let mut pipe = redis::pipe(); «pipe»
            for f in ids { «pipe»
                let key = format!("feed:{f}"); «pipe»
                pipe.zadd(&key, ev.post_id, ev.post_id).ignore(); // score = id ~ thời gian «pipe,zadd»
                pipe.zremrangebyrank(&key, 0, -201).ignore();    // giữ 200 bài mới nhất «pipe»
            }
            pipe.query_async::<()>(&mut s.redis.clone()).await?; // 1 round-trip / 1000 người «pipe»
        }
    }
}

// GET /v1/feed
async fn get_feed(s: &Svc, user_id: i64, cursor: &str, limit: isize) -> Result<FeedPage> { «getfeed»
    let ids: Vec<i64> = if s.strategy == Strategy::Pull { // fan-out on read
        let followees = s.graph.following(user_id).await?;  // ~180 người «followees»
        let lists = try_join_all(followees.iter() «fanread»
            .map(|u| s.post_db.recent_by_user(*u, cursor, limit))).await?; // 180 truy vấn! «fanread»
        merge_k_sorted(lists, limit)            // heap, O(n log k) «merge»
    } else {
        let mut ids: Vec<i64> = s.redis.clone().zrevrangebyscore_limit(format!("feed:{user_id}"), «zrange»
            format!("({cursor}"), "-inf", 0, limit).await?; // 1 lệnh, ~1 ms «zrange,cursor»
        if s.strategy == Strategy::Hybrid { «hybrid»
            let celebs = s.graph.celebs_followed_by(user_id).await?; // vài người «hybrid»
            let mut lists = try_join_all(celebs.iter().map(|c| s.post_cache.recent_by_user(*c, cursor, limit))).await?; «hybrid»
            lists.push(ids); «hybrid»
            ids = merge_k_sorted(lists, limit); «hybrid»
        }
        ids
    };
    let posts = s.post_cache.mget(&ids).await?; // hydrate: ID → nội dung «hydrate»
    Ok(FeedPage { items: rank(posts, user_id), next_cursor: ids.last().copied() }) «hydrate,rank»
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

/* ---------------- Số liệu ---------------- */

const E = (() => {
  const dau = 100e6;
  const feedQps = (dau * 10) / 86400;
  const posts = dau * 0.1;
  const postQps = posts / 86400;
  const fan = postQps * 200;
  const celebDelay = 10e6 / 100e3;
  const cache = dau * 200 * 20;
  const storeDay = posts * 1000;
  return { feedQps, postQps, fan, celebDelay, cache, storeDay };
})();
const qps = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
const gb = (n: number) => `${Math.round(n / 1e9)} GB`;

const EST_ROWS = [
  { what: 'Đọc feed', calc: '100 triệu × 10 / 86 400', val: `≈ ${qps(E.feedQps)}/s (đỉnh ~${qps(E.feedQps * 3)}/s)`, so: 'Đọc nhiều nhất → feed phải có sẵn, đọc ~1 lệnh' },
  { what: 'Đăng bài', calc: '100 triệu × 10% / 86 400', val: `≈ ${qps(E.postQps)}/s`, so: 'Bản thân việc lưu bài rất nhẹ' },
  { what: 'Ghi do fan-out', calc: `${qps(E.postQps)}/s × 200 follower`, val: `≈ ${qps(E.fan)} ghi/s`, so: 'Khuếch đại ×200, nhưng Redis cluster chịu được' },
  { what: 'Một celebrity', calc: '1 bài × 10 triệu follower', val: `10 triệu ghi ≈ ${E.celebDelay} s`, so: 'Một bài chiếm cả cụm worker → fan-out on write vỡ' },
  { what: 'Feed cache', calc: '100 triệu × 200 ID × 20 B', val: `≈ ${gb(E.cache)} RAM`, so: 'Redis cluster chia theo user_id, chỉ lưu ID' },
  { what: 'Lưu bài', calc: '10 triệu bài × 1 KB', val: `≈ ${gb(E.storeDay)}/ngày`, so: 'Shard posts theo id; ảnh/video ở object store + CDN' },
];

/* ---------------- Mô hình ---------------- */

type Node = 'author' | 'reader' | 'gw' | 'post' | 'kafka' | 'fanout' | 'feedsvc' | 'feedcache' | 'postdb' | 'graph' | 'rank';
type Strategy = 'push' | 'pull' | 'hybrid';

interface Stat {
  text: string;
  tone: Tone;
}
interface Feed {
  user: string;
  ids: string[];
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
  posts: string[];
  q: string[];
  fan: Stat;
  feeds: Feed[];
  feedHl: number;
  graph: string[];
  rankOn: boolean;
  writes: string;
  reads: string;
  lag: string;
  page: string[];
  cursor: string;
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'API & dữ liệu', 'Kiến trúc', 'Đăng bài', 'Đọc feed', 'Phân trang', 'Scale'];
const STRAT_LABEL: Record<Strategy, string> = { push: 'fan-out on write', pull: 'fan-out on read', hybrid: 'hybrid' };

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.strategy ?? 'push');
  const strat: Strategy = raw === 'pull' || raw === 'hybrid' ? raw : 'push';
  const celeb = inputs.celeb === true;
  const AUTHOR = celeb ? 'Ca sĩ M' : 'An';
  const FOLLOWERS = celeb ? '10 triệu' : '200';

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
    posts: ['#811 Chi: đi Huế', '#805 Dũng: code xong'],
    q: [],
    fan: { text: '(chờ việc)', tone: 'muted' },
    feeds: [
      { user: 'Bình', ids: ['811', '805', '790'] },
      { user: 'Chi', ids: ['833', '812'] },
      { user: 'Dũng', ids: ['820', '799'] },
    ],
    feedHl: -1,
    graph: [`${AUTHOR} ← ${FOLLOWERS} follower`, 'Bình → theo dõi 180'],
    rankOn: false,
    writes: '-',
    reads: '-',
    lag: '-',
    page: [],
    cursor: '',
    status: { text: 'Bắt đầu bằng câu hỏi, chưa vẽ gì cả', tone: 'muted' },
  });
  const s = r.state;
  const go = (at: Node, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const addToFeeds = (users: string[]) => {
    for (const f of s.feeds) if (users.includes(f.user)) f.ids = ['907', ...f.ids].slice(0, 4);
  };

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: thiết kế bảng tin (news feed)',
    note: (
      <>
        <p>
          <i>"Thiết kế trang chủ kiểu Facebook/Twitter: mở app là thấy bài mới của những người mình theo dõi."</i> Nghe đơn giản, nhưng đây
          là bài toán kinh điển về <b>đánh đổi giữa chi phí ghi và chi phí đọc</b>.
        </p>
        <p>
          Bạn đang xem chiến lược <b>{STRAT_LABEL[strat]}</b>, tác giả là <b>{AUTHOR}</b> ({FOLLOWERS} người theo dõi). Đổi trong Inputs
          để so sánh.
        </p>
      </>
    ),
    log: log.app('đề bài: news feed'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <p>
          Đăng bài (chữ, ảnh), theo dõi/bỏ theo dõi, và xem bảng tin gồm bài của những người mình theo dõi, mới nhất trước (có thể xếp hạng),
          cuộn vô hạn. Ngoài phạm vi: bình luận, like, tìm kiếm, quảng cáo. Thu hẹp phạm vi sớm để dành thời gian cho phần khó.
        </p>
      ),
      log: log.app('chức năng: post, follow, feed, phân trang'),
    },
    () => {
      s.req = 1;
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng',
      note: (
        <>
          <p>
            Mở feed phải nhanh: <b>p99 dưới ~200 ms</b>. Nhưng bài mới xuất hiện trễ vài giây là <b>chấp nhận được</b>: không ai biết bạn
            của mình đăng bài lúc 10:00:00 hay 10:00:04. Đây là chỗ ta được phép chọn <b>eventual consistency</b> để đổi lấy tốc độ.
          </p>
          <p>Ngoài ra: đọc nhiều hơn ghi rất nhiều, và số follower phân bố rất lệch (đa số vài trăm, vài người hàng chục triệu).</p>
        </>
      ),
      log: log.app('phi chức năng: đọc < 200ms, eventual consistency OK'),
    },
    () => {
      s.req = 2;
      st('Đọc phải nhanh; bài mới trễ vài giây không sao: đó là "khe hở" để thiết kế', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: 'Ước lượng: lượt đọc feed',
      note: (
        <p>
          100 triệu người dùng/ngày, mỗi người mở feed 10 lần: 1 tỉ lượt/ngày ≈ <b>{qps(E.feedQps)}/s</b>, cao điểm ~{qps(E.feedQps * 3)}/s.
          Nếu mỗi lượt đọc phải gom bài từ 180 người, đó là hàng triệu truy vấn DB mỗi giây. Ta cần feed được <b>tính sẵn</b>.
        </p>
      ),
      code: 'estimate:@read',
      log: log.app(`feed_qps ≈ ${qps(E.feedQps)}/s`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 1;
      st(`~${qps(E.feedQps)} lượt đọc feed/s: đọc là đường nóng`, 'app');
    },
  );

  r.step(
    {
      title: 'Ước lượng: đăng bài và hệ số khuếch đại fan-out',
      note: (
        <>
          <p>
            10% người dùng đăng 1 bài/ngày: chỉ ~{qps(E.postQps)} bài/s. Nhưng nếu mỗi bài được "rải" vào feed của 200 follower, số lần ghi
            thực tế là <b>~{qps(E.fan)}/s</b>. Đó gọi là <b>write amplification</b>.
          </p>
          <p>23k lệnh ZADD/s vẫn nằm trong khả năng của một Redis cluster vài chục node. Tới đây fan-out on write có vẻ ổn.</p>
        </>
      ),
      code: 'estimate:@write',
      log: log.app(`post_qps ≈ ${qps(E.postQps)}/s → fan-out ≈ ${qps(E.fan)} ghi/s`),
    },
    () => {
      s.est = 3;
    },
  );

  r.step(
    {
      title: 'Ước lượng: một người nổi tiếng đăng bài',
      note: (
        <>
          <p>
            Trung bình 200 follower che giấu phân bố đuôi dài. Một ca sĩ có <b>10 triệu</b> follower đăng một bài = 10 triệu lần ghi. Cả cụm
            worker ghi ~100k/s thì mất <b>~{E.celebDelay} giây</b> cho một bài, trong lúc đó bài của mọi người khác xếp hàng phía sau.
          </p>
          <p>Bài học: ước lượng theo trung bình chưa đủ, phải hỏi "trường hợp xấu nhất trông thế nào?".</p>
        </>
      ),
      code: 'estimate:@celeb',
      log: log.warn(`celebrity: 10M ghi ≈ ${E.celebDelay}s cho 1 bài`),
    },
    () => {
      s.est = 4;
      st('Trung bình thì ổn, đuôi dài thì vỡ: ghi nhớ cho phần đi sâu', 'danger');
    },
  );

  r.step(
    {
      title: 'Ước lượng: bộ nhớ cho feed cache và lưu bài',
      note: (
        <p>
          Feed cache chỉ lưu <b>ID</b> (không lưu nội dung bài): 200 ID × ~20 byte × 100 triệu người ≈ <b>{gb(E.cache)}</b> RAM, chia trên
          Redis cluster theo <code>user_id</code>. Nội dung bài ~{gb(E.storeDay)}/ngày lưu ở DB chia shard; ảnh/video ở object store + CDN.
        </p>
      ),
      code: 'estimate:@mem',
      log: log.ok(`feed cache ≈ ${gb(E.cache)}, posts ≈ ${gb(E.storeDay)}/ngày`),
    },
    () => {
      s.est = 6;
      st('Đủ số liệu để chọn kiến trúc', 'ok');
    },
  );

  /* ================= 3. API & dữ liệu ================= */
  r.step(
    {
      title: 'API: đăng bài và đọc feed bằng cursor',
      note: (
        <>
          <p>
            <code>GET /v1/feed</code> phân trang bằng <b>cursor</b> (ID bài cuối cùng đã thấy), không bằng <code>offset</code>. Feed thay
            đổi liên tục: dùng offset, bài mới chèn lên đầu sẽ đẩy bài cũ xuống và trang 2 lặp lại bài đã thấy. Ta sẽ thấy rõ ở phần phân
            trang.
          </p>
          <p>
            Post ID là <b>Snowflake</b>: tăng theo thời gian, nên "mới hơn" chỉ là "ID lớn hơn" và cursor chỉ là một con số.
          </p>
        </>
      ),
      code: at('api.txt', 'POST /v1/posts..DELETE /v1/users'),
      log: log.app('API: POST /v1/posts, GET /v1/feed?cursor='),
    },
    () => {
      s.phase = 2;
      s.view = 'api';
      s.apiHl = 'api';
    },
  );

  r.step(
    {
      title: 'Dữ liệu: posts, follows, và feed cache',
      note: (
        <>
          <p>
            <code>follows</code> cần index hai chiều: theo <code>follower_id</code> ("tôi theo dõi ai", dùng khi đọc kiểu pull) và theo{' '}
            <code>followee_id</code> ("ai theo dõi tôi", dùng khi fan-out). <code>posts</code> có index <code>(author_id, id DESC)</code> để
            lấy nhanh bài mới nhất của một người.
          </p>
          <p>
            Feed cache là Redis <b>sorted set</b> mỗi người một key, score = post ID. Chỉ lưu ID nên một bài bị sửa/xoá không phải cập nhật ở
            hàng triệu feed: nội dung lấy từ post cache lúc đọc.
          </p>
        </>
      ),
      code: at('api.txt', 'posts(id BIGINT..chỉ lưu ID'),
      log: log.app('posts, follows (2 index), feed:{user} ZSET'),
    },
    () => {
      s.apiHl = 'schema';
    },
  );

  /* ================= 4. Kiến trúc ================= */
  r.step(
    {
      title: 'Kiến trúc: client → gateway → Post service → Post DB',
      note: (
        <p>
          Bắt đầu từ đường ghi tối thiểu. Gateway xác thực, rate limit, định tuyến. Post service lưu bài vào Post DB (nguồn sự thật, chia
          shard theo post ID) và post cache. Mọi service đều stateless (bài <a href="#/lesson/stateless-scaling">Stateless scaling</a>).
        </p>
      ),
      code: 'feed:@create',
      log: log.app('+ gateway, Post service, Post DB + post cache'),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      s.shown = ['author', 'reader', 'gw', 'post', 'postdb'];
      s.hl = ['gw', 'post', 'postdb'];
      st('Khung ghi tối thiểu');
    },
  );

  r.step(
    {
      title: 'Thêm Graph DB: ai theo dõi ai',
      note: (
        <p>
          Quan hệ theo dõi được hỏi theo cả hai chiều với tần suất rất cao, nên thường tách thành một service riêng với cache riêng. Fan-out
          hỏi "ai theo dõi {AUTHOR}?", còn đọc kiểu pull hỏi "Bình theo dõi ai?".
        </p>
      ),
      code: at('api.txt', 'follows(follower_id..INDEX (followee_id)'),
      log: log.app('+ Graph DB (follows)'),
    },
    () => {
      s.shown.push('graph');
      s.hl = ['graph'];
    },
  );

  r.step(
    {
      title: 'Thêm Feed service, feed cache và ranking',
      note: (
        <p>
          Feed service lo đường đọc: lấy danh sách ID (từ feed cache hoặc gom từ DB), <b>hydrate</b> thành nội dung bằng post cache, xếp
          hạng, trả về. Feed cache là Redis cluster chia theo <code>user_id</code>: feed của một người nằm gọn trên một node (bài{' '}
          <a href="#/lesson/redis-cache">Redis cache</a>).
        </p>
      ),
      code: 'feed:@getfeed',
      log: log.app('+ Feed service, Feed cache (Redis), Ranking'),
    },
    () => {
      s.shown.push('feedsvc', 'feedcache', 'rank');
      s.hl = ['feedsvc', 'feedcache'];
    },
  );

  r.step(
    {
      title: strat === 'pull' ? 'Kafka + fan-out worker: chiến lược này không dùng' : 'Thêm Kafka + fan-out worker',
      note:
        strat === 'pull' ? (
          <p>
            Với <b>fan-out on read</b>, không có gì được rải trước: feed được gom lúc đọc. Kafka và fan-out worker để mờ trên sơ đồ để so
            sánh. Ghi rất rẻ; mọi chi phí dồn sang lúc đọc.
          </p>
        ) : (
          <p>
            Post service không tự rải bài vào hàng trăm feed (sẽ làm request đăng bài chậm theo số follower). Nó chỉ bắn event{' '}
            <code>post_created</code> vào Kafka rồi trả <code>201</code>. Fan-out worker đọc event và làm phần nặng ở phía sau (bài{' '}
            <a href="#/lesson/kafka">Kafka</a>). Đây là lý do bài mới "trễ vài giây": ta đã chấp nhận điều đó ở yêu cầu.
          </p>
        ),
      code: strat === 'pull' ? 'feed:@nofan' : 'feed:@worker',
      log: log.app(strat === 'pull' ? 'pull: không fan-out' : '+ Kafka post_created, fan-out workers'),
    },
    () => {
      s.shown.push('kafka', 'fanout');
      s.hl = strat === 'pull' ? [] : ['post', 'kafka', 'fanout', 'feedcache'];
      st('Kiến trúc xong. Giờ chạy luồng đăng bài', 'ok');
    },
  );

  /* ================= 5. Đăng bài ================= */
  r.step(
    {
      title: `${AUTHOR} đăng bài`,
      note: (
        <p>
          {AUTHOR} đăng một bài kèm ảnh. App gửi <code>POST /v1/posts</code>; ảnh đã được upload thẳng lên object store từ trước, request chỉ
          mang ID của ảnh.
        </p>
      ),
      code: 'feed:@createfn',
      log: log.net('POST /v1/posts {text: "Hoàng hôn Đà Lạt"}'),
    },
    () => {
      s.phase = 4;
      s.hl = ['author', 'gw', 'post'];
      go('post', 'post', [{ text: 'POST', tone: 'app' }, { text: '/v1/posts', tone: 'net' }], AUTHOR);
      st('Luồng ghi: đăng bài', 'app');
    },
  );

  r.step(
    {
      title: 'Lưu bài với Snowflake ID #907',
      note: (
        <p>
          Post service sinh ID <code>907</code> (Snowflake, minh hoạ bằng số nhỏ cho dễ đọc), ghi vào Post DB và post cache. Từ giờ bài đã
          tồn tại; câu hỏi còn lại là <b>làm sao để follower nhìn thấy nó</b>.
        </p>
      ),
      code: 'feed:@save',
      log: log.app(`INSERT posts (907, ${AUTHOR}) + postCache.set(907)`),
    },
    () => {
      s.hl = ['post', 'postdb'];
      go('postdb', 'post', [{ text: 'INSERT', tone: 'kernel' }, { text: '#907', tone: 'app' }]);
      s.posts = [`#907 ${AUTHOR}: Đà Lạt`, ...s.posts];
    },
  );

  if (strat === 'pull') {
    r.step(
      {
        title: 'Xong! Không rải bài đi đâu cả',
        note: (
          <>
            <p>
              Với fan-out on read, đăng bài chỉ là một lần ghi DB. {celeb ? 'Kể cả ca sĩ 10 triệu follower cũng chỉ tốn đúng một lần ghi.' : ''}{' '}
              Không có độ trễ lan truyền: ai mở feed ngay sau đó sẽ thấy bài.
            </p>
            <p>Nghe rất hay. Cái giá sẽ hiện ra ở luồng đọc.</p>
          </>
        ),
        code: 'feed:@nofan',
        log: log.ok('201 {id: 907} · 0 lần ghi feed'),
      },
      () => {
        s.hl = ['post', 'gw', 'author'];
        go('author', 'post', [{ text: '201', tone: 'ok' }, { text: '#907', tone: 'app' }]);
        s.writes = '1 INSERT';
        s.lag = '0 s';
        st('Ghi rẻ nhất có thể: 1 lần ghi', 'ok');
      },
    );
  } else if (strat === 'hybrid' && celeb) {
    r.step(
      {
        title: 'Hybrid: 10 triệu follower ≥ ngưỡng → bỏ qua fan-out',
        note: (
          <>
            <p>
              Post service hỏi Graph: Ca sĩ M có 10 triệu follower, vượt ngưỡng <code>CELEB = 100 000</code>. Bài <b>không</b> được rải vào
              feed của ai. Nó chỉ nằm ở post cache trong danh sách "bài gần đây của M", thứ sẽ được đọc rất nhiều nên được nhân bản lên nhiều
              node.
            </p>
            <p>
              Follower của M sẽ lấy bài này <b>lúc đọc</b> (pull), còn bài của người bình thường vẫn được rải trước (push). Mỗi kiểu người
              dùng được xử lý bằng chiến lược hợp với họ.
            </p>
          </>
        ),
        code: 'feed:@celeb',
        log: [log.app('graph.stats(M) → 10,000,000 follower'), log.ok('celeb → skip fan-out, 201')],
      },
      () => {
        s.hl = ['post', 'graph', 'gw', 'author'];
        go('author', 'post', [{ text: '201', tone: 'ok' }, { text: '#907', tone: 'app' }], 'không fan-out');
        s.fan = { text: 'bỏ qua: tác giả là celeb', tone: 'ok' };
        s.writes = '1 INSERT';
        s.lag = '0 s';
        st('Celebrity: ghi 1 lần, follower tự kéo bài khi đọc', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: strat === 'hybrid' ? 'Hybrid: 200 follower < ngưỡng → fan-out như thường' : 'Bắn event post_created, trả 201 ngay',
        note: (
          <p>
            {strat === 'hybrid' ? (
              <>
                Post service hỏi Graph: {AUTHOR} có {FOLLOWERS} follower, dưới ngưỡng 100 000, nên đi đường fan-out on write bình thường.{' '}
              </>
            ) : null}
            Event <code>{'{postId: 907}'}</code> vào Kafka, client nhận <code>201</code> ngay. Người đăng không phải chờ bài được rải tới
            từng follower.
          </p>
        ),
        code: 'feed:@publish',
        log: [log.app('kafka.send(post_created, {postId: 907})'), log.ok('201 {id: 907}')],
      },
      () => {
        s.hl = ['post', 'kafka'];
        s.q = celeb ? ['#907', '#908', '#909'] : ['#907'];
        go('kafka', 'fan', [{ text: 'post_created', tone: 'dns' }, { text: '#907', tone: 'app' }]);
      },
    );
    r.step(
      {
        title: `Worker hỏi Graph: ai theo dõi ${AUTHOR}?`,
        note: celeb ? (
          <p>
            Graph trả về danh sách follower <b>theo trang 1000 người</b>. Với Ca sĩ M là 10 000 trang. Chỉ riêng việc đọc danh sách đã nặng,
            chưa kể ghi.
          </p>
        ) : (
          <p>
            Graph trả về {FOLLOWERS} follower (theo trang 1000 người, ở đây vừa một trang): Bình, Chi, Dũng và 197 người khác. Index{' '}
            <code>follows(followee_id)</code> làm truy vấn này nhanh.
          </p>
        ),
        code: 'feed:@page',
        log: log.app(`graph.followers(${AUTHOR}) → ${FOLLOWERS}`),
      },
      () => {
        s.hl = ['kafka', 'fanout', 'graph'];
        s.fan = { text: `đọc follower: ${FOLLOWERS}`, tone: 'dns' };
        go('graph', 'fan', [{ text: 'followers?', tone: 'dns' }, { text: AUTHOR, tone: 'app' }]);
      },
    );
    if (!celeb) {
      r.step(
        {
          title: 'ZADD #907 vào feed của 200 người',
          note: (
            <>
              <p>
                Worker gom lệnh vào một <b>pipeline</b>: 200 lệnh <code>ZADD feed:x 907 907</code> kèm lệnh cắt feed còn 200 bài, gửi một lần.
                Toàn bộ mất vài chục ms. Feed của Bình, Chi, Dũng giờ có <code>907</code> ở đầu.
              </p>
              <p className="muted">
                Thường chỉ rải cho người <b>hoạt động gần đây</b>. Người không mở app 30 ngày thì không có feed cache; khi họ quay lại, feed được
                dựng lại bằng cách pull.
              </p>
            </>
          ),
          code: 'feed:@pipe',
          log: log.ok('pipeline: 200 × ZADD feed:* 907 → xong trong ~40 ms'),
        },
        () => {
          s.hl = ['fanout', 'feedcache'];
          s.q = [];
          addToFeeds(['Bình', 'Chi', 'Dũng']);
          s.feedHl = 0;
          s.fan = { text: 'ghi 200/200 ✓', tone: 'ok' };
          s.writes = '1 + 200 ZADD';
          s.lag = '< 1 s';
          go('feedcache', 'fan', [{ text: 'ZADD ×200', tone: 'kernel' }, { text: '#907', tone: 'app' }]);
          st('Bài đã nằm sẵn trong feed của mọi follower', 'ok');
        },
      );
    } else {
      r.step(
        {
          title: 'Rải bài cho 10 triệu người: 100 giây, và mọi thứ khác phải chờ',
          note: (
            <>
              <p>
                Sau 12 giây worker mới ghi được ~1.2 triệu feed. Chi đã thấy bài, Bình và Dũng thì chưa. Trong lúc đó, bài <code>#908</code>,{' '}
                <code>#909</code> của người bình thường xếp hàng phía sau trong Kafka: bạn bè của họ cũng phải chờ, dù họ chỉ có 200 follower.
              </p>
              <p>
                Thêm nữa: 10 triệu key Redis bị ghi cùng lúc, hàng triệu feed của người đã lâu không mở app bị ghi vô ích, và nếu ca sĩ đăng 5 bài
                liên tiếp thì nhân 5 tất cả.
              </p>
            </>
          ),
          code: 'feed:@zadd',
          log: [log.warn('fan-out M: 1,200,000 / 10,000,000 (12%) sau 12 s'), log.warn('kafka lag: #908, #909 đang chờ')],
        },
        () => {
          s.hl = ['fanout', 'feedcache', 'kafka'];
          addToFeeds(['Chi']);
          s.feedHl = 1;
          s.fan = { text: '1.2M / 10M (12%)…', tone: 'danger' };
          s.q = ['#908', '#909'];
          s.writes = '10 triệu ZADD';
          s.lag = '~100 s';
          go('feedcache', 'fan', [{ text: 'ZADD', tone: 'danger' }, { text: '1.2M/10M', tone: 'app' }]);
          st('Celebrity làm fan-out on write tắc nghẽn: đây là chỗ cần hybrid', 'danger');
        },
      );
    }
  }

  /* ================= 6. Đọc feed ================= */
  r.step(
    {
      title: 'Bình mở app: GET /v1/feed?limit=3',
      note: (
        <p>
          Bình theo dõi {AUTHOR} và 179 người khác. App gọi <code>GET /v1/feed?limit=3</code> (thực tế 20; dùng 3 cho dễ nhìn). Gateway chuyển
          tới Feed service.
        </p>
      ),
      code: 'feed:@getfeed',
      log: log.net('GET /v1/feed?limit=3'),
    },
    () => {
      s.phase = 5;
      s.feedHl = -1;
      s.hl = ['reader', 'gw', 'feedsvc'];
      go('feedsvc', 'read', [{ text: 'GET', tone: 'app' }, { text: '/v1/feed', tone: 'net' }], 'Bình');
      st('Luồng đọc: mở bảng tin', 'app');
    },
  );

  let page: string[];
  if (strat === 'pull') {
    page = ['907', '811', '805'];
    r.step(
      {
        title: 'Bình theo dõi ai? 180 người',
        note: <p>Feed service hỏi Graph danh sách người Bình theo dõi. Một truy vấn, nhưng nó mở ra 180 truy vấn tiếp theo.</p>,
        code: 'feed:@followees',
        log: log.app('graph.following(Bình) → 180 người'),
      },
      () => {
        s.hl = ['feedsvc', 'graph'];
        go('graph', 'read', [{ text: 'following?', tone: 'dns' }, { text: 'Bình', tone: 'app' }]);
        s.pills = [{ text: 'following: 180', tone: 'dns' }];
      },
    );
    r.step(
      {
        title: 'Scatter: 180 truy vấn "bài mới nhất của X"',
        note: (
          <>
            <p>
              Mỗi người được theo dõi một truy vấn <code>WHERE author_id = ? ORDER BY id DESC LIMIT 3</code>, rải trên nhiều shard của Post DB.
              Chạy song song, nhưng độ trễ của cả lượt đọc bằng <b>truy vấn chậm nhất</b> trong 180 truy vấn (tail latency).
            </p>
            <p>
              Nhân với ~{qps(E.feedQps)} lượt đọc/s: ~2 triệu truy vấn DB mỗi giây.{' '}
              {celeb
                ? 'Tệ hơn: 10 triệu follower của Ca sĩ M đều truy vấn cùng một author_id, tức cùng một shard: hot shard. Bắt buộc phải cache bài gần đây của người nổi tiếng.'
                : ''}
            </p>
          </>
        ),
        code: 'feed:@fanread',
        log: [log.warn('180 × SELECT ... WHERE author_id=? LIMIT 3'), ...(celeb ? [log.warn('hot shard: author_id = M')] : [])],
      },
      () => {
        s.hl = ['feedsvc', 'postdb'];
        go('postdb', 'read', [{ text: 'SELECT ×180', tone: 'danger' }], celeb ? 'hot shard của M' : 'scatter-gather');
        s.pills = [{ text: 'following: 180', tone: 'dns' }, { text: '180 truy vấn', tone: 'danger' }];
        s.reads = '1 + 180 query';
      },
    );
    r.step(
      {
        title: 'Gather: trộn 180 danh sách đã sắp xếp',
        note: (
          <p>
            Mỗi danh sách đã sắp theo ID giảm dần, nên trộn bằng <b>heap</b> (k-way merge): lấy phần tử lớn nhất trong 180 đầu danh sách, lặp
            3 lần. Kết quả: <code>907, 811, 805</code>. Bài <code>907</code> có mặt ngay, không chờ gì: điểm cộng của pull.
          </p>
        ),
        code: 'feed:@merge',
        log: log.app('mergeKSorted(180 lists) → [907, 811, 805]'),
      },
      () => {
        s.hl = ['feedsvc'];
        go('feedsvc', 'read', [{ text: 'merge', tone: 'dns' }, { text: '907 811 805', tone: 'app' }]);
        s.pills = [{ text: 'following: 180', tone: 'dns' }, { text: '180 truy vấn', tone: 'danger' }, { text: 'merge → 3 ID', tone: 'dns' }];
        s.lag = '0 s';
      },
    );
  } else {
    const fromCache = s.feeds[0].ids.slice(0, 3);
    if (strat === 'push') page = fromCache;
    else if (celeb) page = ['907', '811', '805'];
    else page = ['907', '899', '811'];
    r.step(
      {
        title: 'Một lệnh Redis: ZREVRANGEBYSCORE feed:Bình',
        note: (
          <p>
            Feed của Bình đã được tính sẵn: một lệnh lấy 3 ID lớn nhất, ~1 ms. Đây là toàn bộ cái lợi của fan-out on write: đọc rẻ và đều, bất
            kể Bình theo dõi bao nhiêu người.{' '}
            {strat === 'push' && celeb ? (
              <b>Nhưng bài #907 của Ca sĩ M chưa tới feed của Bình: fan-out vẫn đang chạy.</b>
            ) : null}
            {strat === 'hybrid' && celeb ? 'Feed cache chỉ có bài của người bình thường; bài của M không ở đây.' : null}
          </p>
        ),
        code: 'feed:@zrange',
        log: log.app(`ZREVRANGEBYSCORE feed:Bình (+inf -inf LIMIT 0 3 → [${fromCache.join(', ')}]`),
      },
      () => {
        s.hl = ['feedsvc', 'feedcache'];
        s.feedHl = 0;
        go('feedcache', 'read', [{ text: 'ZREVRANGE', tone: 'kernel' }, { text: 'feed:Bình', tone: 'app' }]);
        s.pills = [{ text: `cache: ${fromCache.join(' ')}`, tone: 'kernel' }];
        s.reads = '1 lệnh Redis';
      },
    );
    if (strat === 'hybrid') {
      const celebPost = celeb ? '907' : '899';
      r.step(
        {
          title: 'Hybrid: kéo thêm bài của người nổi tiếng mà Bình theo dõi',
          note: (
            <>
              <p>
                Bình theo dõi 2 người nổi tiếng{celeb ? ' (trong đó có Ca sĩ M)' : ''}. Feed service lấy "bài gần đây" của họ từ post cache (đã
                nhân bản vì ai cũng đọc), được bài <code>#{celebPost}</code>, rồi trộn với 3 ID từ feed cache.
              </p>
              <p>
                Chỉ 2 lần đọc thêm thay vì 180: số người nổi tiếng mỗi người theo dõi thường rất ít. Đó là lý do hybrid giữ được cái lợi của cả
                hai bên.
              </p>
            </>
          ),
          code: 'feed:@hybrid',
          log: [log.app(`celebsFollowedBy(Bình) → 2 · recent → #${celebPost}`), log.app(`merge → [${page.join(', ')}]`)],
        },
        () => {
          s.hl = ['feedsvc', 'postdb', 'graph'];
          s.feedHl = -1;
          go('postdb', 'read', [{ text: 'recent celeb', tone: 'dns' }, { text: '#' + celebPost, tone: 'app' }]);
          s.pills = [
            { text: `cache: ${fromCache.join(' ')}`, tone: 'kernel' },
            { text: `celeb: ${celebPost}`, tone: 'dns' },
            { text: `merge → ${page.length} ID`, tone: 'dns' },
          ];
          s.reads = '1 Redis + 2 celeb';
          if (celeb) s.lag = '0 s';
        },
      );
    }
  }

  r.step(
    {
      title: 'Hydrate rồi trả trang đầu kèm next_cursor',
      note: (
        <>
          <p>
            Có 3 ID, Feed service gọi <code>postCache.mget</code> một lần để lấy nội dung, tên tác giả, số like. Trả về 3 bài và{' '}
            <code>next_cursor = {page[page.length - 1]}</code>: ID bài cuối cùng Bình đã thấy.
          </p>
          {strat === 'push' && celeb ? (
            <p>
              Bình <b>không thấy</b> bài của Ca sĩ M: nó vẫn đang trên đường fan-out. Với ca sĩ, "trễ 100 giây" không còn là chuyện nhỏ (fan
              đang chờ bài mới của thần tượng). Đổi chiến lược sang <b>hybrid</b> để xem cách sửa.
            </p>
          ) : (
            <p>Bài #907 có trong trang đầu.</p>
          )}
        </>
      ),
      code: 'feed:@hydrate',
      log: log.ok(`200 {items: [${page.join(', ')}], next_cursor: ${page[page.length - 1]}}`),
    },
    () => {
      s.hl = ['feedsvc', 'gw', 'reader'];
      s.feedHl = -1;
      s.page = [`trang 1: ${page.map((id) => `#${id}`).join(" ")}`];
      s.cursor = page[page.length - 1];
      go('reader', 'read', [{ text: '200', tone: 'ok' }, { text: page.join(' '), tone: 'app' }], `cursor ${page[page.length - 1]}`);
      st(
        page.includes('907') ? 'Bình thấy bài #907 ở trang đầu' : 'Bình chưa thấy bài #907: fan-out chưa tới lượt',
        page.includes('907') ? 'ok' : 'danger',
      );
    },
  );

  /* ================= 7. Phân trang ================= */
  r.step(
    {
      title: 'Trong lúc Bình đọc, có bài mới #915',
      note: (
        <p>
          Chi đăng bài <code>#915</code> và nó vào đầu feed của Bình. Danh sách bị đẩy xuống một vị trí. Nếu trang 2 được lấy bằng{' '}
          <code>offset=3</code>, phần tử thứ 4 của danh sách mới chính là <code>#{page[page.length - 1]}</code>, bài Bình vừa xem: bị{' '}
          <b>lặp</b>. Ngược lại khi bài bị xoá, offset làm <b>sót</b> bài.
        </p>
      ),
      log: log.warn(`offset=3 sau khi #915 chèn lên đầu → lặp lại #${page[page.length - 1]}`),
    },
    () => {
      s.phase = 6;
      s.hl = ['feedcache'];
      s.feeds[0].ids = ['915', ...s.feeds[0].ids].slice(0, 4);
      s.feedHl = 0;
      s.pills = [];
      go('feedcache', 'new', [{ text: 'ZADD', tone: 'kernel' }, { text: '#915', tone: 'app' }], 'bài mới của Chi');
      st('Offset trôi khi dữ liệu thay đổi; cursor thì không', 'danger');
    },
  );

  r.step(
    {
      title: `Trang 2: cursor=${page[page.length - 1]} → chỉ lấy ID nhỏ hơn`,
      note: (
        <>
          <p>
            App gửi <code>GET /v1/feed?cursor={page[page.length - 1]}</code>. Feed service hỏi "các ID <b>nhỏ hơn</b>{' '}
            {page[page.length - 1]}" (<code>ZREVRANGEBYSCORE feed:Bình ({page[page.length - 1]} -inf LIMIT 0 3</code>). Bài mới chèn lên đầu
            không ảnh hưởng gì: không lặp, không sót.
          </p>
          <p>
            Bài <code>#915</code> sẽ hiện khi Bình kéo xuống để làm mới (lấy các ID <i>lớn hơn</i> ID đầu tiên đã thấy). Xem thêm{' '}
            <a href="#/lesson/rest-api-design">Thiết kế REST API</a>.
          </p>
        </>
      ),
      code: 'feed:@cursor',
      log: log.ok(`GET /v1/feed?cursor=${page[page.length - 1]} → các bài cũ hơn, không lặp`),
    },
    () => {
      s.hl = ['reader', 'gw', 'feedsvc', 'feedcache'];
      go('feedsvc', 'read', [{ text: 'GET', tone: 'app' }, { text: `cursor=${page[page.length - 1]}`, tone: 'net' }]);
      s.page = [s.page[0], `trang 2: các bài < #${s.cursor}`];
    },
  );

  r.step(
    {
      title: 'Xếp hạng: không chỉ theo thời gian',
      note: (
        <>
          <p>
            Feed hiện đại không thuần theo thời gian. Feed service lấy vài trăm <b>ứng viên</b> (từ chính feed cache), rồi Ranking chấm điểm
            mỗi bài: mức thân quen với tác giả, độ mới, lượng tương tác, loại nội dung. Mô hình ML chạy ở đây; cần nhanh (vài chục ms cho cả
            lô).
          </p>
          <p className="muted">
            Khi đã xếp hạng, cursor không còn là "ID nhỏ hơn" nữa: thường server lưu tạm danh sách đã xếp hạng cho phiên đọc và cursor là vị
            trí trong danh sách đó (opaque token).
          </p>
        </>
      ),
      code: 'feed:@rank',
      log: log.app('rank(candidates) → điểm = thân quen × độ mới × tương tác'),
    },
    () => {
      s.hl = ['feedsvc', 'rank'];
      s.rankOn = true;
      go('rank', 'rank', [{ text: 'score', tone: 'dns' }, { text: '500 ứng viên', tone: 'app' }]);
      st('Ranking chạy trên ứng viên đã có sẵn: kiến trúc phía dưới giữ nguyên');
    },
  );

  /* ================= 8. Scale ================= */
  r.step(
    {
      title: 'Đi sâu: điểm nghẽn và các tình huống khó',
      note: (
        <ul>
          <li>
            <b>Hot key</b>: bài của người nổi tiếng được đọc bởi hàng triệu người → nhân bản key trong post cache, cache cục bộ vài giây ở Feed
            service.
          </li>
          <li>
            <b>Bỏ theo dõi / chặn / xoá bài</b>: không dọn ngay hàng triệu feed; lọc lúc đọc (hydrate thấy bài đã xoá thì bỏ), dọn dần ở nền.
          </li>
          <li>
            <b>Người không hoạt động</b>: không fan-out cho họ; dựng lại feed bằng pull khi họ quay lại.
          </li>
          <li>
            <b>Sập Redis node</b>: feed của một phần người dùng mất; dựng lại từ Post DB + Graph (pull). Feed cache là dữ liệu dẫn xuất, không
            phải nguồn sự thật.
          </li>
          <li>
            <b>Kafka lag</b> tăng khi có đợt đăng bài lớn: theo dõi lag và tự động thêm worker (bài <a href="#/lesson/backpressure">Backpressure</a>).
          </li>
        </ul>
      ),
      log: log.app('deep dive: hot key, unfollow, inactive users, cache loss'),
    },
    () => {
      s.phase = 7;
      s.pkt = null;
      s.hl = ['feedcache', 'postdb'];
      s.rankOn = false;
      st('Feed cache chỉ là bản dẫn xuất: mất thì dựng lại, nguồn sự thật là Post DB + Graph', 'app');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Fan-out on write: ghi đắt (×số follower), đọc rẻ (1 lệnh). Fan-out on read: ghi rẻ, đọc đắt (×số người theo dõi). Với tỉ lệ đọc
            cao và phân bố follower lệch, đáp án thực tế là <b>hybrid</b>: push cho người thường, pull cho người nổi tiếng, trộn lúc đọc.
          </p>
          <p>
            Bạn vừa xem <b>{STRAT_LABEL[strat]}</b> với tác giả <b>{AUTHOR}</b>: ghi {s.writes}, đọc {s.reads}, bài mới tới follower sau{' '}
            {s.lag}. Đổi Inputs (thử bật "người nổi tiếng" với từng chiến lược) để so sánh.
          </p>
        </>
      ),
      log: log.ok(`${STRAT_LABEL[strat]}: ghi ${s.writes}, đọc ${s.reads}`),
    },
    () => {
      s.hl = [];
      st(`Đang xem: ${STRAT_LABEL[strat]}, tác giả ${AUTHOR}. Đổi Inputs để so sánh`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const G: Record<Node, [number, number, number, number]> = {
  author: [15, 55, 120, 100],
  reader: [15, 350, 120, 105],
  gw: [155, 185, 100, 135],
  post: [275, 55, 140, 95],
  kafka: [435, 55, 150, 95],
  fanout: [605, 55, 140, 95],
  feedsvc: [435, 180, 150, 140],
  feedcache: [605, 180, 140, 140],
  postdb: [275, 350, 140, 105],
  graph: [435, 350, 150, 105],
  rank: [605, 350, 140, 105],
};
const AT: Record<Node, [number, number]> = {
  author: [75, 135],
  reader: [75, 432],
  gw: [205, 300],
  post: [345, 132],
  kafka: [510, 132],
  fanout: [675, 132],
  feedsvc: [510, 302],
  feedcache: [675, 302],
  postdb: [345, 437],
  graph: [510, 437],
  rank: [675, 437],
};
const WIRES: [Node, Node, [number, number], [number, number]][] = [
  ['author', 'gw', [135, 130], [170, 185]],
  ['reader', 'gw', [135, 380], [170, 320]],
  ['gw', 'post', [240, 185], [285, 150]],
  ['gw', 'feedsvc', [255, 250], [435, 250]],
  ['post', 'kafka', [415, 102], [435, 102]],
  ['post', 'postdb', [345, 150], [345, 350]],
  ['kafka', 'fanout', [585, 102], [605, 102]],
  ['fanout', 'feedcache', [675, 150], [675, 180]],
  ['fanout', 'graph', [600, 150], [592, 350]],
  ['feedsvc', 'feedcache', [585, 250], [605, 250]],
  ['feedsvc', 'graph', [510, 320], [510, 350]],
  ['feedsvc', 'postdb', [435, 320], [415, 350]],
  ['feedsvc', 'rank', [585, 320], [605, 350]],
  ['post', 'graph', [422, 150], [430, 352]],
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

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế bảng tin kiểu mạng xã hội." Mở app là thấy bài mới của những người mình theo dõi, cuộn xuống để xem tiếp.
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Đăng bài (chữ + ảnh)</li>
              <li>Theo dõi / bỏ theo dõi</li>
              <li>Xem feed: bài của người mình theo dõi</li>
              <li>Mới nhất trước, có thể xếp hạng</li>
              <li>Cuộn vô hạn (phân trang)</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>Mở feed nhanh: p99 &lt; 200 ms</li>
              <li>Bài mới trễ vài giây: chấp nhận được (eventual consistency)</li>
              <li>Đọc nhiều hơn ghi rất nhiều</li>
              <li>Số follower lệch: đa số vài trăm, vài người hàng chục triệu</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Bình luận, like</li>
              <li>Tìm kiếm</li>
              <li>Quảng cáo trong feed</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> bao nhiêu người dùng hoạt động? trung bình và tối đa bao nhiêu follower? feed theo thời gian hay xếp
          hạng? bài mới được phép trễ bao lâu?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '4px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '5px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  const fresh = n === 1 ? [0] : n === 3 ? [1, 2] : n === 4 ? [3] : [4, 5];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 100 triệu DAU · mở feed 10 lần/ngày · 10% đăng 1 bài/ngày · trung bình 200 follower · tối đa 10 triệu
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 120 }}>Đại lượng</th>
              <th style={{ ...th, width: 220 }}>Phép tính</th>
              <th style={{ ...th, width: 200 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: fresh.includes(i) ? `color-mix(in srgb, var(--c-${i === 3 ? 'danger' : 'dns'}) 14%, transparent)` : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 12 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700, color: i === 3 ? 'var(--c-danger)' : undefined }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ ...card('muted'), marginTop: 10, fontSize: 14 }}>
        <b>Write amplification:</b> một hành động của người dùng sinh ra bao nhiêu lần ghi thật? Ở đây là ×(số follower). Luôn tính cả trường
        hợp xấu nhất, không chỉ trung bình.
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
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.1fr', gap: 12 }}>
        <div style={card('app', hl === 'api')}>
          <b>API</b>
          <div style={{ marginTop: 6 }}>
            {m('POST', 'app')}
            <span style={mono}>/v1/posts</span>
          </div>
          <div style={{ ...mono, color: 'var(--muted)', margin: '2px 0 0 10px' }}>{'{ text, media_ids }'} → 201 {'{ id }'}</div>
          <div style={{ marginTop: 8 }}>
            {m('GET', 'ok')}
            <span style={mono}>/v1/feed?limit=20&cursor=805</span>
          </div>
          <div style={{ ...mono, margin: '2px 0 0 10px' }}>→ {'{ items: [...], next_cursor }'}</div>
          <div style={{ marginTop: 8 }}>
            {m('POST', 'app')}
            {m('DELETE', 'danger')}
            <span style={mono}>/v1/users/{'{id}'}/follow</span>
          </div>
          <div style={{ marginTop: 10, fontSize: 14 }}>
            <b>Cursor, không offset</b>: feed đổi liên tục, offset sẽ lặp hoặc sót bài. Cursor = ID bài cuối đã thấy (Snowflake tăng theo
            thời gian).
          </div>
        </div>
        <div style={card('kernel', hl === 'schema')}>
          <b>Dữ liệu</b>
          <div style={{ ...mono, marginTop: 6, lineHeight: 1.5 }}>
            <div>
              <b>posts</b>(id PK, author_id, text, media, created_at)
            </div>
            <div style={{ color: 'var(--muted)' }}>&nbsp; INDEX (author_id, id DESC)</div>
            <div style={{ marginTop: 6 }}>
              <b>follows</b>(follower_id, followee_id) PK cả hai
            </div>
            <div style={{ color: 'var(--muted)' }}>&nbsp; INDEX (followee_id) ← fan-out</div>
            <div style={{ marginTop: 6 }}>
              <b>feed:{'{user}'}</b> Redis ZSET
            </div>
            <div style={{ color: 'var(--muted)' }}>&nbsp; member = post_id, score = post_id</div>
          </div>
          <div style={{ marginTop: 8, fontSize: 14 }}>
            Feed chỉ chứa <b>ID</b>. Nội dung lấy từ post cache lúc đọc (hydrate), nên sửa/xoá bài không phải sửa hàng triệu feed.
          </div>
        </div>
      </div>
    </Html>
  );
}

function SidePanel({ s, strat, celeb }: { s: S; strat: Strategy; celeb: boolean }) {
  return (
    <Html x={760} y={52} w={190} h={408}>
      <div style={{ display: 'grid', gap: 8 }}>
        <MiniTable
          title="Số liệu ước lượng"
          tone="dns"
          head={[]}
          rows={[
            ['đọc feed', `~${qps(E.feedQps)}/s`],
            ['đăng bài', `~${qps(E.postQps)}/s`],
            ['fan-out', `~${qps(E.fan)}/s`],
            ['feed cache', gb(E.cache)],
          ]}
        />
        <MiniTable
          title={`${STRAT_LABEL[strat]}${celeb ? ' · celeb' : ''}`}
          tone={s.lag.startsWith('~') ? 'danger' : 'app'}
          head={[]}
          rows={[
            ['ghi', s.writes],
            ['đọc', s.reads],
            ['trễ', s.lag],
          ]}
        />
        <MiniTable
          title="Màn hình Bình"
          tone={s.page.length && !s.page.some((x) => x.includes('#907')) ? 'danger' : 'ok'}
          head={[]}
          rows={s.page.slice(0, 5).map((p) => [p])}
          empty="(chưa mở app)"
        />
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const raw = String(inputs.strategy ?? 'push');
  const strat: Strategy = raw === 'pull' || raw === 'hybrid' ? raw : 'push';
  const celeb = inputs.celeb === true;
  const on = (n: Node) => s.shown.includes(n);
  const h = (n: Node) => s.hl.includes(n);
  const p = s.pkt;
  const pullDim = (n: Node) => strat === 'pull' && (n === 'kafka' || n === 'fanout');
  const box = (n: Node, title: string, sub: string, tone: Tone, children?: ReactNode) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={tone} active={h(n)} dim={pullDim(n)} dashed={pullDim(n)}>
        {children}
      </Box>
    );
  };
  const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.45 };
  const lines = (arr: string[], w: number, hh: number, hl = -1, tone: Tone = 'net') => (
    <Html x={8} y={46} w={w} h={hh}>
      <div style={mono}>
        {arr.map((t, i) => (
          <div
            key={i}
            style={{
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              background: i === hl ? `color-mix(in srgb, var(--c-${tone}) 25%, transparent)` : undefined,
            }}
          >
            {t}
          </div>
        ))}
      </div>
    </Html>
  );

  return (
    <Stage label="Thiết kế news feed">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'api' && <ApiView hl={s.apiHl} />}
      {s.view === 'arch' && (
        <>
          {WIRES.map(([a, b, f, t]) =>
            on(a) && on(b) ? (
              <Wire
                key={a + b}
                from={f}
                to={t}
                tone={a === 'kafka' || b === 'kafka' || a === 'fanout' ? 'dns' : 'net'}
                active={h(a) && h(b)}
                dashed={pullDim(a) || pullDim(b)}
              />
            ) : null,
          )}
          {box('author', 'Tác giả', celeb ? 'Ca sĩ M · 10M' : 'An · 200 follower', 'app')}
          {box('reader', 'Bình', 'người đọc feed', 'app')}
          {box('gw', 'Gateway', 'auth · RL', 'net')}
          {box('post', 'Post service', 'Snowflake ID', 'app')}
          {box(
            'kafka',
            'Kafka',
            'post_created',
            'dns',
            <Slots x={12} y={52} items={s.q.map((e) => ({ id: e, text: e, tone: (e === '#907' ? 'dns' : 'muted') as Tone }))} capacity={3} slotW={40} slotH={26} />,
          )}
          {box('fanout', 'Fan-out', 'workers × N', 'dns', lines([strat === 'pull' ? 'không dùng' : s.fan.text], 124, 40))}
          {box(
            'feedsvc',
            'Feed service',
            'merge · hydrate',
            'app',
            s.pills.map((pl, i) => <Pill key={i} x={10} y={50 + i * 26} text={pl.text} tone={pl.tone} />),
          )}
          {box(
            'feedcache',
            'Feed cache',
            'Redis ZSET/user',
            'kernel',
            lines(
              s.feeds.map((f) => `${f.user}: ${f.ids.slice(0, 3).join(' ')}`).concat(strat === 'pull' ? ['(pull: không dùng)'] : []),
              124,
              86,
              s.feedHl,
              'kernel',
            ),
          )}
          {box('postdb', 'Post DB', '+ post cache', 'net', lines(s.posts.slice(0, 3), 124, 54))}
          {box('graph', 'Graph DB', 'follows', 'net', lines(s.graph, 134, 54))}
          {box('rank', 'Ranking', 'chấm điểm bài', 'muted', lines(s.rankOn ? ['thân quen × mới', '× tương tác'] : ['(tuỳ chọn)'], 124, 54))}
          {p && <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
          <SidePanel s={s} strat={strat} celeb={celeb} />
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
      <h2>1. Yêu cầu</h2>
      <ul>
        <li>
          <b>Chức năng</b>: đăng bài, theo dõi/bỏ theo dõi, xem feed (bài của người mình theo dõi, mới nhất trước hoặc xếp hạng), cuộn vô hạn.
        </li>
        <li>
          <b>Phi chức năng</b>: mở feed p99 &lt; 200 ms; bài mới được phép trễ vài giây (eventual consistency); đọc gấp nhiều lần ghi; số
          follower phân bố đuôi dài.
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
        <code>{`POST /v1/posts                         → 201 { id }
GET  /v1/feed?limit=20&cursor=<id>     → { items, next_cursor }
POST/DELETE /v1/users/{id}/follow

posts(id PK Snowflake, author_id, text, media, created_at)  INDEX (author_id, id DESC)
follows(follower_id, followee_id) PK                        INDEX (followee_id)
feed:{user_id} = Redis ZSET(post_id)   -- chỉ ID, giữ ~200 bài`}</code>
      </pre>

      <h2>4. Kiến trúc tổng thể</h2>
      <p>
        Gateway → Post service (ghi Post DB + post cache, bắn <code>post_created</code> vào Kafka) → Fan-out worker (hỏi Graph, ZADD vào feed
        cache). Đường đọc: Gateway → Feed service (feed cache hoặc gom từ DB, hydrate từ post cache, ranking).
      </p>

      <h2>5. Đi sâu: fan-out khi ghi hay khi đọc</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Fan-out on write (push)</th>
            <th>Fan-out on read (pull)</th>
            <th>Hybrid</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Chi phí đăng bài</td>
            <td>×số follower</td>
            <td>1 lần ghi</td>
            <td>×follower với người thường, 1 với celeb</td>
          </tr>
          <tr>
            <td>Chi phí đọc feed</td>
            <td>1 lệnh Redis</td>
            <td>×số người theo dõi (scatter-gather)</td>
            <td>1 lệnh + vài celeb</td>
          </tr>
          <tr>
            <td>Bài mới tới follower</td>
            <td>Trễ vài giây (celeb: hàng phút)</td>
            <td>Ngay lập tức</td>
            <td>Gần như ngay</td>
          </tr>
          <tr>
            <td>Bộ nhớ</td>
            <td>Feed cache cho mọi người dùng hoạt động</td>
            <td>Không cần feed cache</td>
            <td>Feed cache + cache bài celeb</td>
          </tr>
          <tr>
            <td>Điểm yếu</td>
            <td>Celebrity, người không hoạt động</td>
            <td>Đọc chậm, hot shard của celeb</td>
            <td>Phức tạp hơn, hai đường code</td>
          </tr>
        </tbody>
      </table>
      <p>
        Twitter/X, Facebook, Instagram đều dùng biến thể của hybrid. Ngưỡng "celeb" là một tham số vận hành, có thể chỉnh theo tải.
      </p>

      <h2>6. Đi sâu: phân trang bằng cursor</h2>
      <p>
        Với <code>OFFSET</code>, một bài mới chèn lên đầu làm trang sau lặp lại bài cuối của trang trước; bài bị xoá làm sót bài. Cursor
        ("lấy các ID nhỏ hơn X") ổn định với mọi thay đổi ở phía trên, và với Redis ZSET hay index <code>(author_id, id)</code> nó luôn là một
        lần tìm theo khoá, không phải bỏ qua N dòng. Khi feed được xếp hạng, cursor trở thành token mờ trỏ vào danh sách đã xếp hạng cho
        phiên đó.
      </p>

      <h2>7. Đánh đổi</h2>
      <ul>
        <li>Chọn eventual consistency cho bài mới để đổi lấy feed đọc nhanh và rẻ.</li>
        <li>Feed cache chỉ lưu ID: thêm một bước hydrate khi đọc, nhưng sửa/xoá bài không phải động tới hàng triệu feed.</li>
        <li>Giới hạn feed ~200 bài: người cuộn rất sâu sẽ rơi về đường pull chậm hơn, chấp nhận được vì hiếm.</li>
      </ul>

      <h2>8. Điểm nghẽn và sự cố</h2>
      <ul>
        <li>
          <b>Hot key</b> (bài của celeb): nhân bản, cache cục bộ. Xem <a href="#/lesson/redis-cache">Redis cache</a>,{' '}
          <a href="#/lesson/consistent-hashing">Consistent hashing</a>.
        </li>
        <li>
          <b>Kafka lag</b> khi có đợt bài lớn: tự động thêm worker; ưu tiên fan-out cho người dùng đang online. Xem{' '}
          <a href="#/lesson/kafka">Kafka</a>, <a href="#/lesson/backpressure">Backpressure</a>.
        </li>
        <li>
          <b>Mất feed cache</b>: dựng lại từ Post DB + Graph; feed cache là dữ liệu dẫn xuất.
        </li>
        <li>
          <b>Post DB</b> chia shard theo post ID (ghi đều) và có index theo tác giả; xem <a href="#/lesson/sharding">Sharding</a>,{' '}
          <a href="#/lesson/indexing">Indexing</a>.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Feed chỉ là một câu JOIN follows với posts ORDER BY time."</b> Đúng về logic, nhưng ở 10k lượt đọc/s, mỗi lượt chạm 180 người
          trên nhiều shard, câu đó là thảm hoạ.
        </li>
        <li>
          <b>"Push luôn tốt hơn vì đọc nhanh."</b> Cho tới khi một người có 10 triệu follower đăng bài.
        </li>
        <li>
          <b>"Lưu cả nội dung bài trong feed cache cho nhanh."</b> Bộ nhớ nhân lên hàng trăm lần và mỗi lần sửa bài phải sửa hàng triệu bản
          sao.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Thử feed cache bằng Redis
redis-cli ZADD feed:binh 811 811 805 805 790 790
redis-cli ZADD feed:binh 907 907
redis-cli ZREVRANGEBYSCORE feed:binh +inf -inf LIMIT 0 3      # trang 1
redis-cli ZREVRANGEBYSCORE feed:binh "(805" -inf LIMIT 0 3    # trang 2 theo cursor

# Truy vấn kiểu pull có dùng index (author_id, id) không
EXPLAIN SELECT id FROM posts WHERE author_id = 42 ORDER BY id DESC LIMIT 20;`}</code>
      </pre>
      <p>
        Cùng chặng: <a href="#/lesson/url-shortener">URL shortener</a>, <a href="#/lesson/notification-system">Hệ thống thông báo</a>,{' '}
        <a href="#/lesson/chat-realtime">Chat realtime</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'news-feed',
  section: 'design',
  level: 'Senior',
  order: 762,
  title: 'System design: news feed',
  short: 'News feed',
  summary: 'Bảng tin kiểu mạng xã hội: fan-out khi ghi hay khi đọc, xử lý người nổi tiếng, cache và phân trang.',
  code: [
    { name: 'estimate', lang: 'go', source: '', variants: EST, caption: 'Ước lượng tải, fan-out, bộ nhớ' },
    { name: 'api.txt', lang: 'text', source: API_TXT, caption: 'API và mô hình dữ liệu' },
    { name: 'feed', lang: 'go', source: '', variants: FEED, caption: 'Đăng bài, fan-out, đọc feed (đã đơn giản hoá)' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'push', label: 'Fan-out on write (push)' },
        { value: 'pull', label: 'Fan-out on read (pull)' },
        { value: 'hybrid', label: 'Hybrid (push + pull cho celeb)' },
      ],
    },
    {
      key: 'celeb',
      label: 'Tác giả là người nổi tiếng (10 triệu follower)',
      type: 'toggle',
      hint: 'Tắt: tác giả có 200 follower',
    },
  ],
  defaults: { strategy: 'push', celeb: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người dùng / service / request' },
    { tone: 'net', label: 'Gateway / DB' },
    { tone: 'kernel', label: 'Feed cache (Redis)' },
    { tone: 'dns', label: 'Kafka / fan-out / bước hiện tại' },
    { tone: 'ok', label: 'Thành công' },
    { tone: 'danger', label: 'Nghẽn / chậm / không thấy bài' },
  ],
};

export default lesson;
