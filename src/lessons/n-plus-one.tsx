import type { ReactNode } from 'react';
import type { CodeFile, Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'join' | 'in' | 'loader';

interface Post {
  id: number;
  title: string;
  author: number;
  name: string | null;
}

interface QLog {
  sql: string;
  rows: number;
  srv: number;
}

interface S {
  phase: 'naive' | 'fix' | 'compare';
  posts: Post[];
  loaded: boolean;
  qlog: QLog[];
  /** Câu SQL đang gửi (null = không có gì trên dây) */
  cur: { sql: string; res: string } | null;
  hlUsers: number[];
  hlPosts: number[];
  plan: string;
  queue: number[];
  ids: number[];
  naiveTotal: { q: number; ms1: number; ms20: number } | null;
}

const USERS: Record<number, string> = { 3: 'An', 5: 'Bình', 7: 'Chi', 9: 'Dũng', 12: 'Hà' };
const ALL_POSTS: [number, string, number][] = [
  [110, 'Connection pool', 7],
  [109, 'B-tree index', 3],
  [108, 'MVCC', 7],
  [107, 'Sharding', 9],
  [106, 'Kafka', 3],
  [105, 'Raft', 12],
  [104, 'CDN', 7],
  [103, 'JWT', 5],
  [102, 'gRPC', 9],
  [101, 'Docker', 3],
];

/** Thời gian xử lý phía DB (ms), không tính mạng. */
const SRV = { posts: 0.4, pk: 0.1, join: 0.6, inq: 0.25 };

const POSTS: CodeFile['variants'] = {
  go: {
    file: 'posts.go',
    source: `// posts.go: trang danh sách bài viết (net/http + pgx)
func listPosts(w http.ResponseWriter, r *http.Request) { // GET /posts «route»
	ctx := r.Context()
	rows, _ := db.Query(ctx, "SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT $1", N) «posts»
	posts, _ := pgx.CollectRows(rows, pgx.RowToStructByPos[Post]) «posts»
	out := []PostDTO{}
	for _, p := range posts { «loop»
		var name string // 1 query MỖI vòng:
		db.QueryRow(ctx, "SELECT name FROM users WHERE id = $1", p.AuthorID).Scan(&name) «author»
		out = append(out, PostDTO{ID: p.ID, Title: p.Title, Author: name}) «push»
	}
	json.NewEncoder(w).Encode(out) // 1 + N query cho 1 trang «respond»
}
`,
  },
  node: {
    file: 'posts.ts',
    source: `// routes/posts.ts: trang danh sách bài viết (Express + Sequelize)
app.get("/posts", async (req, res) => { «route»
  const posts = await Post.findAll({ order: [["id", "DESC"]], limit: N }); «posts»
  const out = [];
  for (const p of posts) { «loop»
    const author = await p.getAuthor();     // lazy load: 1 query MỖI vòng «author»
    out.push({ id: p.id, title: p.title, author: author.name }); «push»
  }
  res.json(out);                            // 1 + N query cho 1 trang «respond»
});
`,
  },
  java: {
    file: 'PostController.java',
    source: `// PostController.java: trang danh sách bài viết (Spring Data JPA)
// Post: @ManyToOne(fetch = FetchType.LAZY) User author;  → proxy, chưa nạp

@GetMapping("/posts") «route»
List<PostDto> posts() {
  List<Post> posts = postRepo.findAllByOrderByIdDesc(PageRequest.of(0, N)); «posts»
  List<PostDto> out = new ArrayList<>();
  for (Post p : posts) { «loop»
    String name = p.getAuthor().getName();  // lazy load: 1 query MỖI vòng «author»
    out.add(new PostDto(p.getId(), p.getTitle(), name)); «push»
  }
  return out;                               // 1 + N query cho 1 trang «respond»
}
`,
  },
  csharp: {
    file: 'PostsEndpoint.cs',
    source: `// PostsEndpoint.cs: trang danh sách bài viết (ASP.NET Core + EF Core)
// Post: public virtual User Author { get; set; }  + UseLazyLoadingProxies()

app.MapGet("/posts", async (AppDb db) => { «route»
    var posts = await db.Posts.OrderByDescending(p => p.Id).Take(N).ToListAsync(); «posts»
    var out = new List<PostDto>();
    foreach (var p in posts) { «loop»
        var name = p.Author.Name;           // lazy load: 1 query MỖI vòng «author»
        out.Add(new PostDto(p.Id, p.Title, name)); «push»
    }
    return Results.Ok(out);                 // 1 + N query cho 1 trang «respond»
});
`,
  },
  rust: {
    file: 'posts.rs',
    source: `// posts.rs: trang danh sách bài viết (axum + sqlx)
// Router::new().route("/posts", get(list_posts)) «route»
async fn list_posts(State(db): State<PgPool>) -> Json<Vec<PostDto>> {
    let posts: Vec<Post> = sqlx::query_as("SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT $1") «posts»
        .bind(N).fetch_all(&db).await.unwrap(); «posts»
    let mut out = Vec::new();
    for p in posts { «loop»
        let (name,): (String,) = sqlx::query_as("SELECT name FROM users WHERE id = $1") // 1 query MỖI vòng «author»
            .bind(p.author_id).fetch_one(&db).await.unwrap(); «author»
        out.push(PostDto { id: p.id, title: p.title, author: name }); «push»
    }
    Json(out) // 1 + N query cho 1 trang «respond»
}
`,
  },
};

const FIXES: CodeFile['variants'] = {
  go: {
    file: 'fixes.go',
    source: `// Cách 1: tự viết JOIN, 1 query «c1»
rows, _ := db.Query(ctx, \`SELECT p.id, p.title, u.name FROM posts p «join»
	JOIN users u ON u.id = p.author_id «join,include»
	ORDER BY p.id DESC LIMIT $1\`, N) «join»
out, _ := pgx.CollectRows(rows, pgx.RowToStructByPos[PostDTO]) «join»

// Cách 2: batch WHERE id = ANY($1), luôn đúng 2 query «c2»
posts := latestPosts(ctx, N) // SELECT id, title, author_id FROM posts ... «in-posts»
ids := uniqueAuthorIDs(posts) // bỏ trùng qua map[int64]struct{} «ids»
rows, _ = db.Query(ctx, "SELECT id, name FROM users WHERE id = ANY($1)", ids) «in-query»
users, _ := pgx.CollectRows(rows, pgx.RowToStructByPos[User])
byID := map[int64]string{} «merge»
for _, u := range users { byID[u.ID] = u.Name } «merge»
for i, p := range posts { posts[i].Author = byID[p.AuthorID] } «merge»

// Cách 3: DataLoader (graph-gophers/dataloader), gom các Load() trong một khoảng chờ ngắn «c3»
loader := dataloader.NewBatchedLoader(func(ctx context.Context, ids []int64) []*dataloader.Result[User] { «loader-new»
	users := usersByIDs(ctx, ids) // SELECT id, name FROM users WHERE id = ANY($1) «loader-query»
	res := make([]*dataloader.Result[User], len(ids))
	for i, id := range ids { res[i] = &dataloader.Result[User]{Data: users[id]} } // đúng thứ tự ids «loader-order»
	return res
})
thunks := make([]dataloader.Thunk[User], len(posts)) «loader-use»
for i, p := range posts { thunks[i] = loader.Load(ctx, p.AuthorID) } // chỉ xếp hàng «loader-use»
for i := range posts { u, _ := thunks[i](); posts[i].Author = u.Name }
`,
  },
  node: {
    file: 'fixes.ts',
    source: `// Cách 1: JOIN (eager loading), 1 query «c1»
const posts = await Post.findAll({ «join»
  order: [["id", "DESC"]], limit: N, «join»
  include: [{ model: User, as: "author", attributes: ["name"] }], «join,include»
}); «join»

// Cách 2: batch WHERE id IN (...), luôn đúng 2 query «c2»
const posts = await Post.findAll({ order: [["id", "DESC"]], limit: N }); «in-posts»
const ids = [...new Set(posts.map((p) => p.authorId))]; «ids»
const users = await User.findAll({ where: { id: ids } });  // IN (...) «in-query»
const byId = new Map(users.map((u) => [u.id, u])); «merge»
const out = posts.map((p) => ({ ...p, author: byId.get(p.authorId)!.name })); «merge»

// Cách 3: DataLoader, gom mọi load() trong cùng một tick «c3»
const authorLoader = new DataLoader(async (ids: readonly number[]) => { «loader-new»
  const users = await User.findAll({ where: { id: ids } }); «loader-query»
  const byId = new Map(users.map((u) => [u.id, u]));
  return ids.map((id) => byId.get(id)!);    // đúng thứ tự ids «loader-order»
});
const out = await Promise.all(posts.map(async (p) => ({ «loader-use»
  ...p, author: (await authorLoader.load(p.authorId)).name, «loader-use»
})));
`,
  },
  java: {
    file: 'Fixes.java',
    source: `// Cách 1: JOIN FETCH (eager loading), 1 query «c1»
@EntityGraph(attributePaths = "author")   // nạp kèm tác giả bằng JOIN «join,include»
List<Post> findAllByOrderByIdDesc(Pageable page); «join»
List<Post> posts = postRepo.findAllByOrderByIdDesc(PageRequest.of(0, N)); «join»

// Cách 2: batch WHERE id IN (...), luôn đúng 2 query «c2»
List<Post> posts = postRepo.findAllByOrderByIdDesc(PageRequest.of(0, N)); «in-posts»
Set<Long> ids = posts.stream().map(Post::getAuthorId).collect(toSet()); «ids»
List<User> users = userRepo.findAllById(ids);               // IN (...) «in-query»
Map<Long, User> byId = users.stream().collect(toMap(User::getId, u -> u)); «merge»
List<PostDto> out = posts.stream().map(p -> PostDto.of(p, byId.get(p.getAuthorId()))).toList(); «merge»

// Cách 3: DataLoader (java-dataloader, Spring GraphQL), gom load() rồi dispatch() một lần «c3»
DataLoader<Long, User> loader = DataLoaderFactory.newDataLoader(ids -> «loader-new»
    CompletableFuture.supplyAsync(() -> {
      Map<Long, User> m = userRepo.findAllById(ids).stream() «loader-query»
          .collect(toMap(User::getId, u -> u));
      return ids.stream().map(m::get).toList();   // đúng thứ tự ids «loader-order»
    }));
List<CompletableFuture<User>> authors = posts.stream() «loader-use»
    .map(p -> loader.load(p.getAuthorId())).toList(); // chỉ xếp hàng «loader-use»
loader.dispatch();                                   // gửi 1 batch «loader-new»
`,
  },
  csharp: {
    file: 'Fixes.cs',
    source: `// Cách 1: Include (eager loading), 1 query JOIN «c1»
var posts = await db.Posts «join»
    .OrderByDescending(p => p.Id).Take(N) «join»
    .Include(p => p.Author)                 // LEFT JOIN users «join,include»
    .ToListAsync(); «join»

// Cách 2: batch WHERE id IN (...), luôn đúng 2 query «c2»
var posts = await db.Posts.OrderByDescending(p => p.Id).Take(N).ToListAsync(); «in-posts»
var ids = posts.Select(p => p.AuthorId).Distinct().ToList(); «ids»
var users = await db.Users.Where(u => ids.Contains(u.Id)).ToListAsync(); // = ANY(@ids) «in-query»
var byId = users.ToDictionary(u => u.Id); «merge»
var out = posts.Select(p => new PostDto(p.Id, p.Title, byId[p.AuthorId].Name)).ToList(); «merge»

// Cách 3: DataLoader (HotChocolate GreenDonut), gom LoadAsync() rồi chạy batch một lần «c3»
class AuthorLoader(IBatchScheduler s, IDbContextFactory<AppDb> f) : BatchDataLoader<int, User>(s, new()) { «loader-new»
    protected override async Task<IReadOnlyDictionary<int, User>> LoadBatchAsync(IReadOnlyList<int> ids, CancellationToken ct) {
        await using var db = await f.CreateDbContextAsync(ct);
        return await db.Users.Where(u => ids.Contains(u.Id)).ToDictionaryAsync(u => u.Id, ct); «loader-query»
    }   // trả theo key, loader tự khớp từng id đang chờ «loader-order»
}
var authors = await Task.WhenAll(posts.Select(p => authorLoader.LoadAsync(p.AuthorId))); «loader-use»
`,
  },
  rust: {
    file: 'fixes.rs',
    source: `// Cách 1: JOIN, 1 query «c1»
let out: Vec<PostDto> = sqlx::query_as( «join»
    "SELECT p.id, p.title, u.name FROM posts p «join»
     JOIN users u ON u.id = p.author_id «join,include»
     ORDER BY p.id DESC LIMIT $1", «join»
).bind(N).fetch_all(&db).await?; «join»

// Cách 2: batch WHERE id = ANY($1), luôn đúng 2 query «c2»
let posts: Vec<Post> = latest_posts(&db, N).await?; // SELECT id, title, author_id ... «in-posts»
let ids: Vec<i64> = posts.iter().map(|p| p.author_id).collect::<HashSet<_>>().into_iter().collect(); «ids»
let users: Vec<User> = sqlx::query_as("SELECT id, name FROM users WHERE id = ANY($1)") «in-query»
    .bind(&ids).fetch_all(&db).await?; «in-query»
let by_id: HashMap<i64, String> = users.into_iter().map(|u| (u.id, u.name)).collect(); «merge»
let out: Vec<PostDto> = posts.into_iter().map(|p| PostDto::new(p, &by_id)).collect(); «merge»

// Cách 3: DataLoader (async-graphql), gom các load_one() rồi chạy batch một lần «c3»
impl Loader<i64> for AuthorLoader { «loader-new»
    type Value = User;
    type Error = Arc<sqlx::Error>;
    async fn load(&self, ids: &[i64]) -> Result<HashMap<i64, User>, Self::Error> {
        let users: Vec<User> = sqlx::query_as("SELECT id, name FROM users WHERE id = ANY($1)") «loader-query»
            .bind(ids).fetch_all(&self.0).await?;
        Ok(users.into_iter().map(|u| (u.id, u)).collect()) // trả theo key, loader tự khớp từng id «loader-order»
    }
}
let loader = DataLoader::new(AuthorLoader(db.clone()), tokio::spawn);
let authors = join_all(posts.iter().map(|p| loader.load_one(p.author_id))).await; «loader-use»
`,
  },
};

const SQL_TXT = `-- Postgres log (log_statement = 'all'), N = 5, cách ngây thơ:
SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT 5;
SELECT id, name FROM users WHERE id = 7;
SELECT id, name FROM users WHERE id = 3;
SELECT id, name FROM users WHERE id = 7;   -- hỏi lại y hệt!
SELECT id, name FROM users WHERE id = 9;
SELECT id, name FROM users WHERE id = 3;

-- Cách 1, JOIN:
SELECT p.id, p.title, u.name FROM posts p
  JOIN users u ON u.id = p.author_id
  ORDER BY p.id DESC LIMIT 5;

-- Cách 2 và 3, batch IN:
SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT 5;
SELECT id, name FROM users WHERE id IN (7, 3, 9);
`;

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const ref = (file: string, src: string) => (a: string, b?: string, from = 1) => {
  const s = lineIn(src, a, from);
  return b ? `${file}:${s}-${lineIn(src, b, s)}` : `${file}:${s}`;
};
const sq = ref('sql.txt', SQL_TXT);

const STRAT_LABEL: Record<Strategy, string> = { join: 'JOIN', in: 'batch IN (...)', loader: 'DataLoader' };

const lat = (qs: QLog[], rtt: number) => Math.round(qs.reduce((a, q) => a + rtt + q.srv, 0) * 100) / 100;
const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

function getN(v: unknown) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(3, Math.min(10, Math.round(n))) : 5;
}
function getStrat(v: unknown): Strategy {
  return v === 'in' || v === 'loader' ? v : 'join';
}

function build(inputs: Record<string, unknown>) {
  const N = getN(inputs.n);
  const strat = getStrat(inputs.strategy);
  const base = ALL_POSTS.slice(0, N);
  const freshPosts = (): Post[] => base.map(([id, title, author]) => ({ id, title, author, name: null }));
  const uniq = [...new Set(base.map((p) => p[2]))];

  const r = recorder<S>({
    phase: 'naive',
    posts: freshPosts(),
    loaded: false,
    qlog: [],
    cur: null,
    hlUsers: [],
    hlPosts: [],
    plan: '',
    queue: [],
    ids: [],
    naiveTotal: null,
  });
  const s = r.state;
  const postsSql = `SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT ${N}`;

  /* ---------- Phần 1: N+1 ---------- */
  r.step({
    title: `Trang /posts: ${N} bài mới nhất, kèm tên tác giả`,
    note: (
      <>
        <p>
          Một API rất bình thường: lấy {N} bài viết mới nhất, mỗi bài hiện tên tác giả. Bảng <code>posts</code> có cột{' '}
          <code>author_id</code> trỏ sang bảng <code>users</code>. Code dùng ORM, đọc rất tự nhiên: lấy danh sách bài, rồi với mỗi bài lấy tác
          giả.
        </p>
        <p>Hãy đếm xem đoạn code vô hại này gửi bao nhiêu câu SQL xuống database.</p>
      </>
    ),
    code: 'posts:@route',
    log: log.app(`GET /posts?limit=${N}`),
  });

  s.loaded = true;
  s.qlog.push({ sql: postsSql, rows: N, srv: SRV.posts });
  s.cur = { sql: postsSql, res: `${N} hàng (id, title, author_id)` };
  s.plan = 'Index Scan Backward using posts_pkey';
  s.hlPosts = base.map((p) => p[0]);
  r.step({
    title: 'Query 1: lấy danh sách bài viết',
    note: (
      <p>
        Lệnh lấy danh sách bài sinh ra đúng một câu SELECT. DB trả về {N} hàng, mỗi hàng có <code>author_id</code> nhưng <b>chưa có tên</b>{' '}
        tác giả (cột tên nằm ở bảng khác). Một round-trip, 0.4 ms trên DB. Tốt.
      </p>
    ),
    code: 'posts:@posts',
    log: log.net(`#1 ${postsSql} → ${N} rows`),
  });

  const seen = new Set<number>();
  const individual = Math.min(N, 4);
  for (let i = 0; i < individual; i++) {
    const p = s.posts[i];
    const sql = `SELECT id, name FROM users WHERE id = ${p.author}`;
    const dup = seen.has(p.author);
    seen.add(p.author);
    s.qlog.push({ sql, rows: 1, srv: SRV.pk });
    s.cur = { sql, res: `1 hàng: ${USERS[p.author]}` };
    s.plan = 'Index Scan using users_pkey';
    s.hlUsers = [p.author];
    s.hlPosts = [p.id];
    p.name = USERS[p.author];
    let note: ReactNode;
    if (i === 0)
      note = (
        <>
          <p>
            Vòng lặp chạy bài đầu tiên. Với ORM, lấy tác giả trông như đọc một thuộc tính (Sequelize <code>p.getAuthor()</code>, JPA{' '}
            <code>p.getAuthor().getName()</code>, EF Core <code>p.Author.Name</code>), nhưng thực ra là <b>lazy loading</b>: ORM phải gửi
            một câu SQL mới để lấy tác giả của <i>riêng</i> bài này rồi chờ kết quả quay về. Bản Go/Rust viết thẳng một{' '}
            <code>QueryRow</code>/<code>fetch_one</code> trong vòng lặp: cùng một vấn đề.
          </p>
          <p>Query thứ 2. Câu SQL cực nhanh trên DB (0.1 ms, tra primary key), nhưng vẫn tốn trọn một round-trip mạng.</p>
        </>
      );
    else if (dup)
      note = (
        <p>
          Bài #{p.id} cũng của tác giả {p.author} ({USERS[p.author]}), ORM vừa hỏi xong. Nhưng lazy loading không nhớ gì giữa các vòng lặp:{' '}
          <b>hỏi lại y hệt</b>. Query thứ {s.qlog.length}. (Hibernate và EF Core có identity map theo phiên nên có thể bỏ qua id trùng, nhưng vẫn
          tốn một query cho mỗi tác giả khác nhau.)
        </p>
      );
    else
      note = (
        <p>
          Vòng {i + 1}: lại một câu SELECT nữa cho tác giả {p.author}. Các vòng chạy <b>tuần tự</b> vì mỗi vòng chờ kết quả query ngay trong{' '}
          <code>for</code>: vòng sau chỉ bắt đầu khi kết quả vòng trước đã về. Query thứ {s.qlog.length}.
        </p>
      );
    r.step({
      title: `Vòng ${i + 1}: lấy tác giả → users id = ${p.author}${dup ? ' (lại!)' : ''}`,
      note,
      code: 'posts:@author',
      log: dup ? log.warn(`#${s.qlog.length} ${sql} (trùng)`) : log.net(`#${s.qlog.length} ${sql}`),
    });
  }

  if (N > individual) {
    const rest = s.posts.slice(individual);
    for (const p of rest) {
      s.qlog.push({ sql: `SELECT id, name FROM users WHERE id = ${p.author}`, rows: 1, srv: SRV.pk });
      p.name = USERS[p.author];
    }
    s.cur = { sql: `SELECT id, name FROM users WHERE id = ${rest[rest.length - 1].author}`, res: `… thêm ${rest.length} lần nữa` };
    s.hlUsers = [...new Set(rest.map((p) => p.author))];
    s.hlPosts = rest.map((p) => p.id);
    r.step({
      title: `Vòng ${individual + 1}…${N}: thêm ${rest.length} query giống hệt`,
      note: (
        <p>
          Các vòng còn lại lặp lại đúng mẫu đó: mỗi bài một câu <code>SELECT … WHERE id = ?</code>, mỗi câu một round-trip. Không có gì sai về
          logic, kết quả hoàn toàn đúng. Chỉ có số lượng là sai.
        </p>
      ),
      code: 'posts:@loop,@author,@push',
      log: log.net(`#${individual + 2}…#${N + 1}: ${rest.length} × SELECT users WHERE id = ?`),
    });
  }

  s.cur = null;
  s.hlUsers = [];
  s.hlPosts = [];
  s.plan = '';
  const naive = { q: s.qlog.length, ms1: lat(s.qlog, 1), ms20: lat(s.qlog, 20) };
  r.step({
    title: `Trả JSON: 1 + ${N} = ${N + 1} query cho một trang`,
    note: (
      <>
        <p>
          Đó là lý do có tên <b>N+1</b>: 1 query lấy danh sách cha, cộng N query lấy con, mỗi phần tử một câu. Trong {N + 1} câu, chỉ có{' '}
          {uniq.length + 1} câu thực sự cần thiết (có {uniq.length} tác giả khác nhau).
        </p>
        <p>
          Thời gian DB làm việc thật chỉ khoảng {fmt(SRV.posts + N * SRV.pk)} ms. Phần còn lại là <b>chờ mạng</b>: {N + 1} round-trip nối
          đuôi nhau.
        </p>
      </>
    ),
    code: 'posts:@respond',
    log: log.warn(`GET /posts: ${N + 1} queries, ${naive.ms1} ms @RTT 1ms`),
  });

  s.hlPosts = [];
  r.step({
    title: 'Nhận ra N+1 trong log: một mẫu SQL lặp lại N lần',
    note: (
      <>
        <p>
          Dấu hiệu nhận biết trong query log (bảng dưới): <b>cùng một câu SQL, chỉ khác tham số</b>, lặp lại liên tục trong cùng một request,
          ngay sau một câu SELECT trả về N hàng. Số câu tăng tuyến tính theo kích thước trang.
        </p>
        <p>
          Công cụ: bật log SQL của ORM ở môi trường dev, <code>pg_stat_statements</code> (cột <code>calls</code> rất lớn so với số request), APM
          trace (Datadog, Sentry, OpenTelemetry) hiện một "thác" span DB nhỏ giống hệt nhau. Rails có gem <i>bullet</i>, Django có{' '}
          <i>nplusone</i>/<i>django-debug-toolbar</i> báo thẳng lỗi này.
        </p>
      </>
    ),
    code: sq('cách ngây thơ', 'WHERE id = 3;'),
    log: log.app('pattern: SELECT … FROM users WHERE id = $1 × N'),
  });

  s.naiveTotal = naive;
  r.step({
    title: `Vì sao máy dev không thấy chậm: ${naive.ms1} ms (RTT 1 ms) vs ${naive.ms20} ms (RTT 20 ms)`,
    note: (
      <>
        <p>
          Latency ≈ (số query) × RTT + thời gian DB. Trên laptop, DB chạy ở <code>localhost</code>, RTT ~0.05 ms: {N + 1} query vẫn chưa tới 2
          ms, không ai để ý. Trên production, DB ở máy khác cùng DC (RTT ~1 ms): <b>{naive.ms1} ms</b>. App ở region khác DB, hoặc DB managed
          qua proxy (RTT 20 ms): <b>{naive.ms20} ms</b> chỉ để render một trang.
        </p>
        <p>
          Và N thường không phải {N}: trang 50 bài là 51 query, ~1 s ở RTT 20 ms. Mỗi request còn giữ kết nối DB suốt thời gian đó, làm{' '}
          <a href="#/lesson/connection-pool">connection pool</a> cạn nhanh hơn.
        </p>
      </>
    ),
    code: 'posts:@loop,@author,@push',
    log: log.warn(`RTT 1ms: ${naive.ms1} ms · RTT 20ms: ${naive.ms20} ms`),
  });

  /* ---------- Phần 2: sửa ---------- */
  s.phase = 'fix';
  s.posts = freshPosts();
  s.loaded = false;
  s.qlog = [];
  s.cur = null;
  r.step({
    title: `Sửa: lấy dữ liệu theo lô, bằng ${STRAT_LABEL[strat]}`,
    note: (
      <>
        <p>
          Ý tưởng chung của mọi cách sửa: <b>đừng hỏi từng cái một</b>. Gom tất cả <code>author_id</code> cần dùng rồi hỏi một lần, hoặc để DB
          tự ghép hai bảng. Số query không còn phụ thuộc N.
        </p>
        <p>
          Bài này đang chạy cách <b>{STRAT_LABEL[strat]}</b> (đổi trong Inputs). Query log được xoá để đo lại từ đầu.
        </p>
      </>
    ),
    code: strat === 'join' ? 'fixes:@c1' : strat === 'in' ? 'fixes:@c2' : 'fixes:@c3',
    log: log.app(`fix = ${STRAT_LABEL[strat]}`),
  });

  if (strat === 'join') {
    const sql = `SELECT p.id, p.title, u.name FROM posts p JOIN users u ON u.id = p.author_id ORDER BY p.id DESC LIMIT ${N}`;
    s.loaded = true;
    s.qlog.push({ sql, rows: N, srv: SRV.join });
    s.cur = { sql, res: `${N} hàng (id, title, name)` };
    s.plan = 'Nested Loop: posts_pkey ⨝ users_pkey';
    s.hlUsers = uniq;
    s.hlPosts = base.map((p) => p[0]);
    for (const p of s.posts) p.name = USERS[p.author];
    r.step({
      title: 'Eager loading → một câu JOIN',
      note: (
        <p>
          Báo trước cho ORM là sẽ cần tác giả (<b>eager loading</b>: Sequelize <code>include</code>, JPA <code>@EntityGraph</code>/
          <code>JOIN FETCH</code>, EF Core <code>Include</code>), hoặc tự viết <code>JOIN</code> với pgx/sqlx. Kết quả là một câu{' '}
          <code>JOIN</code>, mỗi hàng trả về đã có sẵn tên. Một round-trip duy nhất, bất kể N.
        </p>
      ),
      code: 'fixes:@join',
      log: log.net(`#1 ${sql.slice(0, 60)}… → ${N} rows`),
    });

    r.step({
      title: 'DB tự ghép: Nested Loop qua index',
      note: (
        <>
          <p>
            Planner đọc {N} bài mới nhất qua <code>posts_pkey</code> (đọc ngược), rồi với mỗi bài tra <code>users_pkey</code> ngay{' '}
            <b>bên trong DB</b>. Vẫn là N lần tra index, nhưng mỗi lần tốn vài micro giây trong bộ nhớ, không phải 1 round-trip mạng. Xem thêm{' '}
            <a href="#/lesson/join-algorithms">thuật toán JOIN</a>.
          </p>
          <p className="muted">Cột author_id cần có index nếu bạn hay JOIN theo chiều ngược lại (từ users sang posts).</p>
        </>
      ),
      code: sq('Cách 1, JOIN', 'LIMIT 5;'),
      log: log.os('EXPLAIN: Limit → Nested Loop → Index Scan posts_pkey, Index Scan users_pkey'),
    });

    s.cur = null;
    s.hlUsers = [];
    r.step({
      title: 'Cẩn thận: JOIN với quan hệ 1-nhiều nhân bản hàng',
      note: (
        <>
          <p>
            Ở đây mỗi bài có đúng một tác giả nên JOIN rất gọn. Nhưng nếu nạp kèm thêm <code>comments</code> (1 bài nhiều bình
            luận) và <code>tags</code>, số hàng trả về = bài × bình luận × tag: <b>cartesian explosion</b>. Tên tác giả và tiêu đề bị lặp lại
            trong hàng trăm hàng.
          </p>
          <p>
            Thêm nữa, <code>LIMIT {N}</code> trên kết quả JOIN 1-nhiều sẽ cắt theo số hàng chứ không phải số bài. Vì vậy nhiều ORM chuyển sang
            chiến lược "query riêng cho mỗi quan hệ" (Prisma, EF Core <code>AsSplitQuery</code>, Django <code>prefetch_related</code>): chính là
            cách 2.
          </p>
        </>
      ),
      code: 'fixes:@include',
      log: log.app('1-nhiều: cân nhắc split query thay vì JOIN'),
    });
  } else {
    s.loaded = true;
    s.qlog.push({ sql: postsSql, rows: N, srv: SRV.posts });
    s.cur = { sql: postsSql, res: `${N} hàng` };
    s.plan = 'Index Scan Backward using posts_pkey';
    s.hlPosts = base.map((p) => p[0]);
    r.step({
      title: 'Query 1: vẫn lấy danh sách bài như cũ',
      note: (
        <p>
          Bước này không đổi: một câu SELECT lấy {N} bài. Điểm khác nằm ở cách lấy tác giả: thay vì hỏi trong vòng lặp, ta{' '}
          {strat === 'in' ? 'tự gom id lại' : 'để DataLoader gom hộ'}.
        </p>
      ),
      code: strat === 'in' ? 'fixes:@in-posts' : 'fixes:@loader-use',
      log: log.net(`#1 ${postsSql} → ${N} rows`),
    });

    s.cur = null;
    s.plan = '';
    s.hlPosts = [];
    if (strat === 'in') {
      s.ids = uniq;
      r.step({
        title: `Gom author_id, bỏ trùng: [${uniq.join(', ')}]`,
        note: (
          <p>
            Chạy trong bộ nhớ app, không có query nào: lấy <code>authorId</code> của {N} bài rồi bỏ trùng bằng <code>Set</code>. {N} bài nhưng
            chỉ có <b>{uniq.length}</b> tác giả khác nhau. Lazy loading ở phần 1 đã hỏi {N} lần, có {N - uniq.length} lần thừa.
          </p>
        ),
        code: 'fixes:@ids',
        log: log.app(`ids = [${uniq.join(', ')}]`),
      });
    } else {
      s.queue = base.map((p) => p[2]);
      r.step({
        title: `${N} lời gọi load() xếp vào hàng chờ, chưa gửi query nào`,
        note: (
          <>
            <p>
              Code gọi <code>load(authorId)</code> cho cả {N} bài (Node <code>Promise.all</code>, Java list <code>CompletableFuture</code>, C#{' '}
              <code>Task.WhenAll</code>, Rust <code>join_all</code>, Go danh sách thunk). DataLoader <b>không gửi SQL ngay</b>: nó chỉ ghi id
              vào hàng chờ và trả về một future/promise. Code mỗi bài vẫn viết như thể lấy từng tác giả một.
            </p>
            <p>Hàng chờ: [{s.queue.join(', ')}]. DataLoader cũng nhớ id trùng, nên mỗi id chỉ được hỏi một lần.</p>
          </>
        ),
        code: 'fixes:@loader-use',
        log: log.app(`loader queue: [${s.queue.join(', ')}]`),
      });
      s.ids = uniq;
      r.step({
        title: 'Tới lượt gom: DataLoader gọi batch function một lần',
        note: (
          <p>
            Tới thời điểm gom (Node: hết tick hiện tại, hẹn bằng <code>process.nextTick</code>, xem bài{' '}
            <a href="#/lesson/event-loop">JS event loop</a>; Go: hết khoảng chờ ngắn ~16 ms; Java: khi gọi <code>dispatch()</code>; C#/Rust:
            scheduler của loader), nó lấy toàn bộ hàng chờ, bỏ trùng thành [{uniq.join(', ')}] và gọi{' '}
            <b>batch function</b> đúng một lần.
          </p>
        ),
        code: 'fixes:@loader-new',
        log: log.app(`batch([${uniq.join(', ')}])`),
      });
    }

    const inSql = `SELECT id, name FROM users WHERE id IN (${uniq.join(', ')})`;
    s.qlog.push({ sql: inSql, rows: uniq.length, srv: SRV.inq });
    s.cur = { sql: inSql, res: `${uniq.length} hàng` };
    s.plan = 'Index Scan using users_pkey (id = ANY)';
    s.hlUsers = uniq;
    s.queue = [];
    r.step({
      title: `Query 2: WHERE id IN (${uniq.join(', ')})`,
      note: (
        <p>
          Một câu duy nhất lấy cả {uniq.length} tác giả. DB tra primary key {uniq.length} lần trong cùng một lần thực thi. Dù trang có 10 hay
          100 bài, vẫn chỉ <b>2 query</b>. (Với PostgreSQL nên viết <code>WHERE id = ANY($1)</code> và truyền mảng (pg, pgx, sqlx, Npgsql đều hỗ trợ), để câu SQL không đổi
          theo số phần tử và tận dụng được prepared statement.)
        </p>
      ),
      code: strat === 'in' ? 'fixes:@in-query' : 'fixes:@loader-query',
      log: log.net(`#2 ${inSql} → ${uniq.length} rows`),
    });

    s.cur = null;
    s.plan = '';
    s.hlUsers = [];
    for (const p of s.posts) p.name = USERS[p.author];
    s.hlPosts = base.map((p) => p[0]);
    r.step({
      title: strat === 'in' ? 'Ghép trong bộ nhớ bằng Map' : 'Trả kết quả về đúng từng lời gọi load()',
      note:
        strat === 'in' ? (
          <p>
            Dựng <code>Map(id → user)</code> rồi gán tên cho từng bài: O(N) trong RAM, vài micro giây. Lưu ý thứ tự kết quả của{' '}
            <code>IN (...)</code> không đảm bảo, nên phải tra theo id chứ đừng ghép theo vị trí.
          </p>
        ) : (
          <p>
            Batch function phải trả mảng <b>cùng độ dài và cùng thứ tự</b> với <code>ids</code> (Node, Go, Java), hoặc trả map theo key (C#, Rust)
            để DataLoader khớp đúng kết quả cho từng lời gọi đang chờ. Mỗi request nên tạo loader mới: cache của DataLoader là theo request, không phải cache toàn cục.
          </p>
        ),
      code: strat === 'in' ? 'fixes:@merge' : 'fixes:@loader-order',
      log: log.ok(`${N} bài đã có tên tác giả`),
    });
  }

  s.hlPosts = [];
  const fixQ = s.qlog.length;
  const fix1 = lat(s.qlog, 1);
  const fix20 = lat(s.qlog, 20);
  r.step({
    title: `Đo lại: ${fixQ} query, ${fix1} ms (RTT 1 ms) · ${fix20} ms (RTT 20 ms)`,
    note: (
      <p>
        Trước: {naive.q} query, {naive.ms1} ms / {naive.ms20} ms. Sau: <b>{fixQ}</b> query, <b>{fix1}</b> ms / <b>{fix20}</b> ms. Ở RTT 20 ms
        trang nhanh hơn khoảng <b>{Math.round(naive.ms20 / fix20)} lần</b>. Quan trọng hơn: con số này không còn tăng theo N. Thử kéo N lên 10
        để thấy chênh lệch rõ hơn.
      </p>
    ),
    code: strat === 'join' ? sq('Cách 1, JOIN') : sq('Cách 2 và 3'),
    log: log.ok(`${naive.q} → ${fixQ} queries; ${naive.ms20} → ${fix20} ms @RTT 20ms`),
  });

  /* ---------- So sánh ---------- */
  s.phase = 'compare';
  s.cur = null;
  r.step({
    title: 'So sánh bốn cách với cùng N',
    note: (
      <>
        <p>
          Bảng bên dưới tính cho N = {N}. Cách ngây thơ tăng tuyến tính theo N × RTT. JOIN luôn 1 query; batch IN và DataLoader luôn 2 query
          (thêm 1 cho mỗi quan hệ cần nạp).
        </p>
        <p>
          Chọn cách nào? JOIN khi quan hệ nhiều-1 (bài → tác giả) và cần lọc/sắp xếp theo cột bảng kia. Batch IN khi quan hệ 1-nhiều hoặc dữ
          liệu nằm ở service/DB khác. DataLoader khi code được tách thành nhiều resolver độc lập (GraphQL), không ai thấy toàn bộ danh sách để
          tự gom.
        </p>
      </>
    ),
    log: log.app('compare: naive vs JOIN vs IN vs DataLoader'),
  });

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          N+1 xảy ra khi code lấy dữ liệu liên quan <b>trong vòng lặp</b>, thường bị giấu sau lazy loading của ORM. Mỗi query nhanh nhưng mỗi
          query tốn một round-trip, nên tổng latency ≈ (N+1) × RTT. Sửa bằng JOIN/eager loading, batch <code>WHERE id IN (...)</code>, hoặc
          DataLoader để gom tự động.
        </p>
        <p>
          Đổi <b>cách sửa</b> và <b>N</b> trong Inputs để so sánh. Liên quan: <a href="#/lesson/sql-joins">SQL JOIN</a>,{' '}
          <a href="#/lesson/indexing">Index</a>, <a href="#/lesson/connection-pool">Connection pool</a>.
        </p>
      </>
    ),
    log: log.ok('Đừng query trong vòng lặp'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function readsUser(sql: string, id: number) {
  if (!sql.startsWith('SELECT id, name FROM users')) return false;
  if (sql.endsWith(`id = ${id}`)) return true;
  const m = sql.match(/IN \(([^)]*)\)/);
  return !!m && m[1].split(', ').includes(String(id));
}

function compareRows(N: number) {
  const base = ALL_POSTS.slice(0, N);
  const u = new Set(base.map((p) => p[2])).size;
  const naive: QLog[] = [{ sql: '', rows: N, srv: SRV.posts }, ...base.map(() => ({ sql: '', rows: 1, srv: SRV.pk }))];
  const join: QLog[] = [{ sql: '', rows: N, srv: SRV.join }];
  const inq: QLog[] = [
    { sql: '', rows: N, srv: SRV.posts },
    { sql: '', rows: u, srv: SRV.inq },
  ];
  return [
    { key: 'naive', name: 'Lazy loading (N+1)', q: naive.length, a: lat(naive, 1), b: lat(naive, 20) },
    { key: 'join', name: 'JOIN / eager loading', q: 1, a: lat(join, 1), b: lat(join, 20) },
    { key: 'in', name: 'Batch WHERE id IN (...)', q: 2, a: lat(inq, 1), b: lat(inq, 20) },
    { key: 'loader', name: 'DataLoader (tự gom)', q: 2, a: lat(inq, 1), b: lat(inq, 20) },
  ];
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const N = getN(inputs.n);
  const strat = getStrat(inputs.strategy);
  const q = s.qlog;
  const tot1 = lat(q, 1);
  const tot20 = lat(q, 20);

  // Rút gọn log nếu dài
  type Row = { i: number; q: QLog } | { gap: number };
  let rows: Row[] = q.map((x, i) => ({ i, q: x }));
  if (q.length > 8) rows = [...rows.slice(0, 5), { gap: q.length - 7 }, ...rows.slice(q.length - 2)];

  const grid = '34px 1fr 50px 60px 70px 76px';
  let cum1 = 0;
  let cum20 = 0;
  const cums = q.map((x) => {
    cum1 += 1 + x.srv;
    cum20 += 20 + x.srv;
    return [cum1, cum20];
  });

  const userIds = Object.keys(USERS).map(Number);

  return (
    <Stage label="Mô phỏng N+1 query">
      <Label x={20} y={30} size={18} weight={700}>
        {s.phase === 'naive' ? `N+1 query · N = ${N} bài · lazy loading` : `N+1 query · N = ${N} · cách sửa: ${STRAT_LABEL[strat]}`}
      </Label>
      {s.naiveTotal && (
        <Pill x={940 - (`trước khi sửa: ${s.naiveTotal.q} query`.length * 6.7 + 14)} y={14} text={`trước khi sửa: ${s.naiveTotal.q} query`} tone="danger" />
      )}

      {/* App */}
      <Box
        x={20}
        y={48}
        w={300}
        h={250}
        title="App: GET /posts"
        sub={s.phase === 'naive' ? 'ORM · await trong vòng for' : STRAT_LABEL[strat]}
        tone="app"
        active={s.hlPosts.length > 0}
      />
      <Html x={30} y={96} w={280} h={196}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '18px' }}>
          {!s.loaded ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(chưa có dữ liệu)</div>
          ) : (
            s.posts.map((p) => (
              <div
                key={p.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '0 5px',
                  borderRadius: 4,
                  background: s.hlPosts.includes(p.id) ? 'color-mix(in srgb, var(--c-app) 20%, transparent)' : 'transparent',
                }}
              >
                <span style={{ whiteSpace: 'nowrap' }}>
                  #{p.id} {p.title}
                </span>
                <span style={{ color: p.name ? 'var(--c-ok)' : 'var(--c-danger)', whiteSpace: 'nowrap' }}>
                  {p.name ?? `author ${p.author}?`}
                </span>
              </div>
            ))
          )}
        </div>
      </Html>

      {/* Dây + SQL đang gửi */}
      <Html x={336} y={50} w={288} h={124}>
        <div className="minitable tone-net" style={{ padding: '5px 9px', height: '100%' }}>
          <div style={{ fontSize: 13.5, color: 'var(--muted)' }}>
            {s.cur ? 'SQL đang gửi' : s.queue.length ? 'DataLoader: hàng chờ' : s.ids.length ? 'id cần lấy (đã bỏ trùng)' : 'Trên dây'}
          </div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '16px', marginTop: 2 }}>
            {s.cur ? (
              s.cur.sql
            ) : s.queue.length ? (
              <>load({s.queue.join('), load(')})</>
            ) : s.ids.length ? (
              <>[{s.ids.join(', ')}]</>
            ) : (
              <span style={{ color: 'var(--muted)' }}>(không có query nào)</span>
            )}
          </div>
        </div>
      </Html>
      <Wire from={[320, 196]} to={[640, 196]} tone="net" arrow="end" active={!!s.cur} label={s.cur ? 'query →' : undefined} />
      <Wire from={[640, 236]} to={[320, 236]} tone="ok" arrow="end" active={!!s.cur} label={s.cur ? `← ${s.cur.res}` : undefined} />
      <Pill x={336} y={262} text={`query: ${q.length}`} tone={q.length > 3 ? 'danger' : 'net'} solid={!!s.cur} />
      <Pill x={440} y={262} text={`round-trip: ${q.length}`} tone="kernel" />

      {/* DB */}
      <Box x={640} y={48} w={300} h={250} title="PostgreSQL" sub={s.plan || 'posts · users'} tone="hw" active={!!s.cur} />
      <Html x={652} y={96} w={276} h={196}>
        <div className="minitable tone-hw" style={{ padding: '2px 0' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '50px 1fr 90px', fontSize: 13, color: 'var(--muted)', padding: '0 8px' }}>
            <span>users.id</span>
            <span>name</span>
            <span>đọc</span>
          </div>
          {userIds.map((id) => {
            const hits = s.phase === 'compare' ? 0 : q.filter((x) => readsUser(x.sql, id)).length;
            const hl = s.hlUsers.includes(id);
            return (
              <div
                key={id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '50px 1fr 90px',
                  fontFamily: 'var(--mono)',
                  fontSize: 12,
                  lineHeight: '24px',
                  padding: '0 8px',
                  borderTop: '1px solid color-mix(in srgb, var(--c-hw) 25%, transparent)',
                  background: hl ? 'color-mix(in srgb, var(--c-hw) 30%, transparent)' : 'transparent',
                  fontWeight: hl ? 700 : 400,
                }}
              >
                <span>{id}</span>
                <span>{USERS[id]}</span>
                <span style={{ color: hits > 1 ? 'var(--c-danger)' : 'var(--muted)' }}>{hits ? `${hits} lần` : ''}</span>
              </div>
            );
          })}
          <div style={{ fontSize: 12.5, color: 'var(--muted)', padding: '2px 8px', borderTop: '1px solid color-mix(in srgb, var(--c-hw) 25%, transparent)' }}>
            {s.phase === 'naive' ? 'mỗi lần đọc = 1 round-trip từ app' : strat === 'join' ? 'JOIN đọc users ngay trong DB' : 'IN: đọc nhiều id trong 1 lần'}
          </div>
        </div>
      </Html>

      {/* Query log / so sánh */}
      <Html x={20} y={310} w={920} h={222}>
        {s.phase === 'compare' ? (
          <div className="minitable tone-app" style={{ padding: '6px 12px', height: '100%' }}>
            <div style={{ fontSize: 15, marginBottom: 4 }}>So sánh với N = {N} (latency = số query × RTT + thời gian DB)</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px 150px 150px', fontSize: 13.5, color: 'var(--muted)' }}>
              <span>Cách</span>
              <span>Số query</span>
              <span>RTT = 1 ms</span>
              <span>RTT = 20 ms</span>
            </div>
            {compareRows(N).map((row) => {
              const me = row.key === strat;
              const bad = row.key === 'naive';
              return (
                <div
                  key={row.key}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 90px 150px 150px',
                    fontFamily: 'var(--mono)',
                    fontSize: 12.5,
                    lineHeight: '28px',
                    borderTop: '1px solid var(--line-2)',
                    background: me ? 'color-mix(in srgb, var(--c-ok) 18%, transparent)' : 'transparent',
                    color: bad ? 'var(--c-danger)' : undefined,
                    fontWeight: me ? 700 : 400,
                  }}
                >
                  <span>
                    {row.name}
                    {me ? '  ← bạn chọn' : ''}
                  </span>
                  <span>{row.q}</span>
                  <span>{fmt(row.a)} ms</span>
                  <span>
                    {fmt(row.b)} ms
                    <span
                      style={{
                        display: 'inline-block',
                        verticalAlign: 'middle',
                        marginLeft: 6,
                        height: 8,
                        width: Math.max(2, Math.min(60, row.b / 4)),
                        background: bad ? 'var(--c-danger)' : 'var(--c-ok)',
                        borderRadius: 3,
                      }}
                    />
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="minitable tone-kernel" style={{ padding: '4px 10px', height: '100%' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14.5 }}>
              <span>Query log của request này</span>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 12.5 }}>
                tổng: <b>{q.length}</b> query · <b>{tot1}</b> ms @RTT 1 ms · <b style={{ color: q.length > 3 ? 'var(--c-danger)' : undefined }}>{tot20}</b> ms @RTT
                20 ms
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: grid, fontSize: 13, color: 'var(--muted)', borderBottom: '1px solid var(--line-2)' }}>
              <span>#</span>
              <span>SQL</span>
              <span>rows</span>
              <span>DB</span>
              <span>Σ@1ms</span>
              <span>Σ@20ms</span>
            </div>
            {q.length === 0 && <div style={{ color: 'var(--muted)', marginTop: 4 }}>(chưa có query nào)</div>}
            {rows.map((row, k) =>
              'gap' in row ? (
                <div key={`g${k}`} style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '17px', color: 'var(--c-danger)', paddingLeft: 34 }}>
                  … {row.gap} câu SELECT … FROM users WHERE id = ? giống hệt …
                </div>
              ) : (
                <div
                  key={row.i}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: grid,
                    fontFamily: 'var(--mono)',
                    fontSize: 11.5,
                    lineHeight: '17px',
                    fontWeight: row.i === q.length - 1 ? 700 : 400,
                    color: row.q.sql.includes('WHERE id = ') && s.phase === 'naive' && row.i >= 1 ? 'var(--c-danger)' : undefined,
                  }}
                >
                  <span>{row.i + 1}</span>
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', paddingRight: 8 }}>{row.q.sql}</span>
                  <span>{row.q.rows}</span>
                  <span>{row.q.srv} ms</span>
                  <span>{fmt(cums[row.i][0])}</span>
                  <span>{fmt(cums[row.i][1])}</span>
                </div>
              ),
            )}
          </div>
        )}
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>N+1 là gì, vì sao nguy hiểm?</h2>
      <p>
        N+1 query là khi code chạy <b>1</b> query lấy danh sách N phần tử, rồi <b>N</b> query nữa để lấy dữ liệu liên quan cho từng phần tử. Mỗi
        query riêng lẻ đều nhanh, nên nhìn vào slow query log sẽ không thấy gì. Nhưng các query chạy nối tiếp, mỗi cái tốn một round-trip mạng,
        nên tổng latency ≈ (N+1) × RTT. Lỗi này gần như vô hình trên máy dev (DB ở localhost) và chỉ lộ ra trên production.
      </p>
      <p>
        Ngoài latency, N+1 còn: giữ kết nối DB lâu hơn (pool cạn nhanh hơn, xem <a href="#/lesson/connection-pool">Connection pool</a>), làm
        DB tốn CPU cho parse/plan/gửi kết quả hàng nghìn câu nhỏ, và làm hệ thống sụp theo dữ liệu: trang có 10 bài thì ổn, khách hàng có 2.000
        đơn hàng thì timeout.
      </p>

      <h2>Vì sao ORM dễ sinh ra N+1</h2>
      <ul>
        <li>
          <b>Lazy loading</b>: <code>post.author</code> (Hibernate, Rails, Django, Sequelize <code>getAuthor()</code>) trông như truy cập thuộc
          tính nhưng âm thầm gửi một query.
        </li>
        <li>
          <b>Serializer/template</b>: vòng lặp nằm trong template hoặc trong hàm <code>toJSON</code>, người viết controller không thấy.
        </li>
        <li>
          <b>GraphQL</b>: mỗi field có resolver riêng; resolver <code>Post.author</code> chạy N lần, mỗi lần một query, nếu không có DataLoader.
        </li>
      </ul>

      <h2>Ba cách sửa</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Số query</th>
            <th>Hợp khi</th>
            <th>Lưu ý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>JOIN / eager loading (<code>include</code>, <code>select_related</code>, <code>JOIN FETCH</code>)</td>
            <td>1</td>
            <td>Quan hệ nhiều-1 hoặc 1-1, cần lọc/sắp xếp theo bảng kia</td>
            <td>1-nhiều làm nhân bản hàng; nhiều include lồng nhau gây cartesian explosion</td>
          </tr>
          <tr>
            <td>Batch <code>WHERE id IN (...)</code> (<code>prefetch_related</code>, <code>includes</code> của Rails, split query)</td>
            <td>1 + số quan hệ</td>
            <td>1-nhiều, dữ liệu ở service/DB khác, cache</td>
            <td>Danh sách IN rất dài: chia lô (vd 1.000), hoặc dùng <code>= ANY($1)</code></td>
          </tr>
          <tr>
            <td>DataLoader (batch + cache theo request)</td>
            <td>1 + số quan hệ</td>
            <td>GraphQL, code chia nhỏ thành nhiều hàm độc lập</td>
            <td>Batch function phải trả đúng thứ tự; tạo loader mới cho mỗi request</td>
          </tr>
        </tbody>
      </table>
      <p>
        Một lựa chọn nữa là <b>phi chuẩn hoá</b>: lưu sẵn <code>author_name</code> trong <code>posts</code> nếu trang này cực nóng, đổi lại phải
        cập nhật khi tác giả đổi tên. Hoặc cache tác giả (bài <a href="#/lesson/cache-aside">Cache-aside</a>), nhưng cache không thay được việc
        sửa N+1: N lần gọi Redis vẫn là N round-trip.
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Query nào cũng dưới 1 ms, vậy DB không phải vấn đề."</b> Đúng là DB không chậm; chậm là số lần đi lại. Hãy nhìn số query mỗi
          request, không chỉ thời gian mỗi query.
        </li>
        <li>
          <b>"Chạy song song N query bằng Promise.all là xong."</b> Latency giảm, nhưng DB vẫn nhận N query, pool bị chiếm N kết nối cùng lúc.
          Gom lô vẫn tốt hơn.
        </li>
        <li>
          <b>"JOIN luôn tốt hơn hai query."</b> Không hẳn: JOIN 1-nhiều kéo theo dữ liệu cha lặp lại cho mỗi hàng con, có khi tốn băng thông
          hơn hai query gọn.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Postgres: câu nào được gọi nhiều nhất (cần extension pg_stat_statements)
SELECT calls, round(mean_exec_time::numeric, 3) AS ms, query
FROM pg_stat_statements ORDER BY calls DESC LIMIT 10;

-- Log mọi câu SQL trong môi trường dev
ALTER SYSTEM SET log_statement = 'all'; SELECT pg_reload_conf();

-- So sánh kế hoạch của JOIN
EXPLAIN ANALYZE
SELECT p.id, p.title, u.name FROM posts p JOIN users u ON u.id = p.author_id
ORDER BY p.id DESC LIMIT 20;

// Sequelize: in SQL kèm thời gian
new Sequelize(url, { logging: console.log, benchmark: true });`}</code>
      </pre>
      <p>
        Trong trace (bài <a href="#/lesson/logging-tracing">Logging &amp; tracing</a>), N+1 hiện ra như một "cầu thang" gồm nhiều span DB nhỏ
        giống nhau nối đuôi. Đặt cảnh báo khi số query mỗi request vượt ngưỡng (vd &gt; 20) là cách bắt lỗi này sớm.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'n-plus-one',
  section: 'db',
  order: 512,
  level: 'Junior',
  title: 'Vấn đề N+1 query',
  short: 'N+1 query',
  summary: 'Một trang danh sách gây ra 101 câu SQL. Xem ORM sinh ra N+1 thế nào và sửa bằng JOIN hoặc batch IN.',
  code: [
    { name: 'posts', lang: 'go', source: '', variants: POSTS, caption: 'Code lấy dữ liệu gây ra N+1' },
    { name: 'fixes', lang: 'go', source: '', variants: FIXES, caption: 'Ba cách sửa' },
    { name: 'sql.txt', lang: 'text', source: SQL_TXT, caption: 'SQL mà DB thực sự nhận được' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách sửa',
      type: 'select',
      options: [
        { value: 'join', label: 'JOIN (eager loading)' },
        { value: 'in', label: 'Batch WHERE id IN (...)' },
        { value: 'loader', label: 'DataLoader (gom theo tick)' },
      ],
    },
    { key: 'n', label: 'Số bài viết N', type: 'range', min: 3, max: 10, step: 1 },
  ],
  defaults: { strategy: 'join', n: 5 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Code / dữ liệu trong app' },
    { tone: 'net', label: 'Câu SQL gửi đi' },
    { tone: 'ok', label: 'Kết quả trả về / đã có tên tác giả' },
    { tone: 'hw', label: 'Database' },
    { tone: 'kernel', label: 'Query log' },
    { tone: 'danger', label: 'Query lặp lại / thiếu dữ liệu' },
  ],
};

export default lesson;
