import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Lane = 'c' | 'api' | 'db';
type NodeSt = 'idle' | 'run' | 'wait' | 'done' | 'dup' | 'err';
type Mode = 'none' | 'tree' | 'payload' | 'deep';

interface Msg {
  id: string;
  from: Lane;
  to: Lane;
  text: string;
  tone: Tone;
}
interface Line {
  t: string;
  tone?: Tone;
}
interface Panel {
  title: string;
  tone: Tone;
  lines: Line[];
}
interface TNode {
  text: string;
  st: NodeSt;
}
interface PayRow {
  req: string;
  kb: string;
  used: string;
  waste: string;
}
interface Stats {
  http: number;
  rt: number;
  sql: number;
  kb: number;
}
interface S {
  msgs: Msg[];
  req: Panel;
  mode: Mode;
  tree: Record<string, TNode>;
  pay: PayRow[];
  payHl: number[];
  aux: Panel | null;
  stats: Stats;
  verdict: { text: string; tone: Tone } | null;
}

const L = (t: string, tone?: Tone): Line => ({ t, tone });

/* ---------------- Code ---------------- */

const SCHEMA = `# schema.graphql: hợp đồng có kiểu giữa client và server
type Query {
  feed(first: Int = 10): [Post!]!
  user(id: ID!): User
}

type Post {
  id: ID!
  title: String!
  body: String!
  author: User!
  commentCount: Int!
}

type User {
  id: ID!
  name: String!
  avatarUrl: String
  email: String!                 # nhạy cảm: resolver tự kiểm quyền
  friends(first: Int = 50): [User!]!
}

# Màn hình Trang chủ: client chọn ĐÚNG các trường cần
query HomeFeed {
  feed(first: 3) {
    id
    title
    author { name avatarUrl }
    commentCount
  }
}

# Trên dây: POST /graphql {"query":"query HomeFeed {…}","variables":{}}
# APQ: GET /graphql?extensions={"persistedQuery":{"version":1,"sha256Hash":"9c1f…"}}

# Truy vấn độc hại: mỗi tầng friends ×50
query Boom {
  user(id: 7) {
    friends { friends { friends { friends { friends { name } } } } }
  }
}
`;

const RESOLVERS: CodeFile['variants'] = {
  go: {
    file: 'resolvers.go',
    source: `// resolvers.go: gqlgen, mỗi trường có một hàm resolver (+ dataloadgen)
func (r *queryResolver) Feed(ctx context.Context, first int) ([]*Post, error) { «feed»
	return r.db.Posts(ctx, "SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT $1", «feed»
		min(first, 50)) // chặn first quá lớn «feed»
}

// id, title: resolver mặc định, gqlgen đọc thẳng field của struct Post (không I/O) «default»
// ❌ Không DataLoader: mỗi post tự gọi DB → N+1 «n1»
func (r *postResolver) Author(ctx context.Context, p *Post) (*User, error) { «nAuthor»
	return r.db.User(ctx, "SELECT * FROM users WHERE id = $1", p.AuthorID) «nAuthor»
}
func (r *postResolver) CommentCount(ctx context.Context, p *Post) (int, error) { «nCount»
	return r.db.Int(ctx, "SELECT count(*) FROM comments WHERE post_id = $1", p.ID) «nCount»
}

// ✅ Có DataLoader: resolver chỉ "đăng ký" key, loader gom lại
func (r *postResolverDL) Author(ctx context.Context, p *Post) (*User, error) { «dl»
	return For(ctx).User.Load(ctx, p.AuthorID) «dl»
}
func (r *postResolverDL) CommentCount(ctx context.Context, p *Post) (int, error) { «dl»
	return For(ctx).CommentCount.Load(ctx, p.ID) «dl»
}

func NewLoaders(db *pgxpool.Pool) *Loaders { // MỚI cho mỗi request (middleware gắn vào ctx) «perReq»
	return &Loaders{
		User: dataloadgen.NewLoader(func(ctx context.Context, ids []int64) ([]*User, []error) { // ids đã bỏ trùng «batchUser»
			byID := queryUsers(ctx, db, "SELECT id, name, avatar_url FROM users WHERE id = ANY($1)", ids) «batchUser»
			out := make([]*User, len(ids))
			for i, id := range ids {
				out[i] = byID[id] // đúng THỨ TỰ của ids, thiếu → nil «order»
			}
			return out, nil
		}),
		CommentCount: dataloadgen.NewLoader(func(ctx context.Context, postIDs []int64) ([]int, []error) { «batchCount»
			n := countBy(ctx, db, "SELECT post_id, count(*) FROM comments WHERE post_id = ANY($1) GROUP BY post_id", postIDs) «batchCount»
			out := make([]int, len(postIDs))
			for i, id := range postIDs {
				out[i] = n[id] // thiếu → 0 «order»
			}
			return out, nil
		}),
	}
}

srv := handler.New(graph.NewExecutableSchema(cfg))
srv.Use(DepthLimit(5))                        // luật validate tự viết (gqlgen chưa có sẵn) «rules»
srv.Use(extension.FixedComplexityLimit(1000)) // chi phí: hàm complexity nhân theo first «rules,cost»
srv.Use(extension.AutomaticPersistedQuery{Cache: redisCache}) // APQ: hash → query «apq»
`,
  },
  node: {
    file: 'resolvers.ts',
    source: `// resolvers.ts: Apollo Server, mỗi trường có một hàm resolver
import DataLoader from "dataloader";

const resolvers = {
  Query: {
    feed: (_: unknown, { first }: { first: number }, ctx: Ctx) => ctx.db.any( «feed»
      "SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT $1", «feed»
      [Math.min(first, 50)]),                       // chặn first quá lớn «feed»
  },
  Post: {
    // id, title: resolver mặc định, chỉ đọc post.id, post.title (không I/O) «default»
    // ❌ Không DataLoader: mỗi post tự gọi DB → N+1 «n1»
    author: (post: Post, _: unknown, ctx: Ctx) => «nAuthor»
      ctx.db.one("SELECT * FROM users WHERE id = $1", [post.author_id]), «nAuthor»
    commentCount: (post: Post, _: unknown, ctx: Ctx) => «nCount»
      ctx.db.one("SELECT count(*) FROM comments WHERE post_id = $1", [post.id]).then((r) => +r.count), «nCount»
  },
};

// ✅ Có DataLoader: resolver chỉ "đăng ký" key, loader gom lại
const resolversDL = {
  Post: {
    author: (post: Post, _: unknown, ctx: Ctx) => ctx.loaders.user.load(post.author_id), «dl»
    commentCount: (post: Post, _: unknown, ctx: Ctx) => ctx.loaders.commentCount.load(post.id), «dl»
  },
};

function createLoaders(db: Db) {                    // MỚI cho mỗi request «perReq»
  return {
    user: new DataLoader(async (ids: readonly number[]) => { // ids = [7, 9]: đã bỏ trùng «batchUser»
      const rows = await db.any("SELECT id, name, avatar_url FROM users WHERE id = ANY($1)", [ids]); «batchUser»
      const byId = new Map(rows.map((u) => [u.id, u]));
      return ids.map((id) => byId.get(id) ?? null); // đúng THỨ TỰ của ids «order»
    }),
    commentCount: new DataLoader(async (postIds: readonly number[]) => { «batchCount»
      const rows = await db.any("SELECT post_id, count(*) AS n FROM comments" + «batchCount»
        " WHERE post_id = ANY($1) GROUP BY post_id", [postIds]); «batchCount»
      const n = new Map(rows.map((r) => [r.post_id, +r.n]));
      return postIds.map((id) => n.get(id) ?? 0); «order»
    }),
  };
}

const server = new ApolloServer({
  typeDefs, resolvers,
  validationRules: [depthLimit(5), costLimit({ max: 1000 })], «rules»
  // costLimit: tự viết hoặc dùng graphql-query-complexity «cost»
  persistedQueries: { cache: redisCache },          // APQ: hash → query «apq»
});
await startStandaloneServer(server, {
  context: async ({ req }) => ({ db, user: await auth(req), loaders: createLoaders(db) }), «perReq»
});
`,
  },
  java: {
    file: 'PostGraph.java',
    source: `// PostGraph.java: Spring for GraphQL, mỗi trường có một hàm resolver
@Controller
@RequiredArgsConstructor
class PostGraph {
  private final JdbcClient db;

  @QueryMapping «feed»
  List<Post> feed(@Argument int first) { «feed»
    return db.sql("SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT ?") «feed»
        .param(Math.min(first, 50)).query(Post.class).list();     // chặn first quá lớn «feed»
  }

  // id, title: resolver mặc định, đọc getter của Post (không I/O) «default»
  // ❌ Không DataLoader: mỗi post tự gọi DB → N+1 «n1»
  @SchemaMapping User author(Post post) { «nAuthor»
    return db.sql("SELECT * FROM users WHERE id = ?").param(post.authorId()).query(User.class).single(); «nAuthor»
  }
  @SchemaMapping int commentCount(Post post) { «nCount»
    return db.sql("SELECT count(*) FROM comments WHERE post_id = ?").param(post.id()).query(Integer.class).single(); «nCount»
  }
}

// ✅ Có DataLoader: @BatchMapping thay cho @SchemaMapping ở trên «dl»
@Controller @RequiredArgsConstructor // Spring tạo DataLoaderRegistry MỚI cho mỗi request, gom key của cả tầng Post «dl,perReq»
class PostGraphDL {
  private final JdbcClient db;

  @BatchMapping(typeName = "Post", field = "author") «batchUser»
  Map<Post, User> author(List<Post> posts) { «batchUser»
    Long[] ids = posts.stream().map(Post::authorId).distinct().toArray(Long[]::new);   // bỏ trùng
    Map<Long, User> byId = db.sql("SELECT id, name, avatar_url FROM users WHERE id = ANY(?)").param(ids) «batchUser»
        .query(User.class).stream().collect(toMap(User::id, u -> u));
    return posts.stream().filter(p -> byId.containsKey(p.authorId())) // ghép lại theo key, thiếu → null «order»
        .collect(toMap(p -> p, p -> byId.get(p.authorId()))); «order»
  }
  @BatchMapping(typeName = "Post", field = "commentCount") «batchCount»
  Map<Post, Integer> commentCount(List<Post> posts) { «batchCount»
    Map<Long, Integer> n = new HashMap<>();
    db.sql("SELECT post_id, count(*) FROM comments WHERE post_id = ANY(?) GROUP BY post_id") «batchCount»
        .param(posts.stream().map(Post::id).toArray(Long[]::new)).query(rs -> { n.put(rs.getLong(1), rs.getInt(2)); });
    return posts.stream().collect(toMap(p -> p, p -> n.getOrDefault(p.id(), 0))); // thiếu → 0 «order»
  }
}

// GraphQlConfig (@Configuration)
@Bean GraphQlSourceBuilderCustomizer limits(PersistedQueryCache redisCache) {
  return b -> b.instrumentation(List.of(new MaxQueryDepthInstrumentation(5), «rules»
          new MaxQueryComplexityInstrumentation(1000)))  // chi phí: FieldComplexityCalculator nhân theo first «rules,cost»
      .configureGraphQl(g -> g.preparsedDocumentProvider(new ApolloPersistedQuerySupport(redisCache))); // APQ «apq»
}
`,
  },
  csharp: {
    file: 'PostResolvers.cs',
    source: `// PostResolvers.cs: Hot Chocolate, mỗi trường có một hàm resolver
public class Query
{
    public Task<List<Post>> Feed(int first, AppDb db) => «feed»
        db.QueryAsync<Post>("SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT @n", «feed»
            new { n = Math.Min(first, 50) });                   // chặn first quá lớn «feed»
}

[ExtendObjectType<Post>] // id, title: resolver mặc định, đọc property của Post (không I/O) «default»
public class PostResolvers
{
    // ❌ Không DataLoader: mỗi post tự gọi DB → N+1 «n1»
    public Task<User> Author([Parent] Post post, AppDb db) => «nAuthor»
        db.QuerySingleAsync<User>("SELECT * FROM users WHERE id = @id", new { id = post.AuthorId }); «nAuthor»
    public Task<int> CommentCount([Parent] Post post, AppDb db) => «nCount»
        db.ScalarAsync<int>("SELECT count(*) FROM comments WHERE post_id = @id", new { id = post.Id }); «nCount»
}

// ✅ Có DataLoader: resolver chỉ "đăng ký" key, loader gom lại
[ExtendObjectType<Post>]
public class PostResolversDL
{
    public Task<User?> Author([Parent] Post p, IUserByIdDataLoader users) => users.LoadAsync(p.AuthorId); «dl»
    public Task<int> CommentCount([Parent] Post p, ICommentCountDataLoader counts) => counts.LoadAsync(p.Id); «dl»
}

public static class Loaders // HC sinh UserByIdDataLoader…, scope = MỖI request «perReq»
{
    [DataLoader] // ids đã bỏ trùng «batchUser»
    public static async Task<IReadOnlyDictionary<long, User>> GetUserByIdAsync(IReadOnlyList<long> ids, AppDb db) => «batchUser»
        (await db.QueryAsync<User>("SELECT id, name, avatar_url FROM users WHERE id = ANY(@ids)", new { ids })) «batchUser»
            .ToDictionary(u => u.Id);               // HC ghép lại theo key, thiếu → null «order»

    [DataLoader] «batchCount»
    public static async Task<IReadOnlyDictionary<long, int>> GetCommentCountAsync(IReadOnlyList<long> postIds, AppDb db) => «batchCount»
        (await db.QueryAsync<(long PostId, int N)>( «batchCount»
            "SELECT post_id, count(*) FROM comments WHERE post_id = ANY(@postIds) GROUP BY post_id", new { postIds })) «batchCount»
            .ToDictionary(r => r.PostId, r => r.N); // thiếu → 0 «order»
}

builder.Services.AddGraphQLServer().AddQueryType<Query>().AddTypeExtension<PostResolversDL>()
    .AddMaxExecutionDepthRule(5) «rules»
    .ModifyCostOptions(o => o.MaxFieldCost = 1000)   // chi phí ước tính, nhân theo first «rules,cost»
    .UseAutomaticPersistedOperationPipeline().AddRedisOperationDocumentStorage(_ => redis); // APQ «apq»
`,
  },
  rust: {
    file: 'resolvers.rs',
    source: `// resolvers.rs: async-graphql, mỗi trường có một hàm resolver
#[Object]
impl Query {
    async fn feed(&self, ctx: &Context<'_>, #[graphql(default = 10)] first: i32) -> Result<Vec<Post>> { «feed»
        Ok(sqlx::query_as("SELECT id, title, author_id FROM posts ORDER BY id DESC LIMIT $1") «feed»
            .bind(first.min(50)).fetch_all(ctx.data::<PgPool>()?).await?) // chặn first quá lớn «feed»
    }
}

// id, title: #[derive(SimpleObject)] đọc thẳng field của Post (không I/O) «default»
#[ComplexObject]
impl Post {
    // ❌ Không DataLoader: mỗi post tự gọi DB → N+1 «n1»
    async fn author(&self, ctx: &Context<'_>) -> Result<User> { «nAuthor»
        Ok(sqlx::query_as("SELECT * FROM users WHERE id = $1").bind(self.author_id).fetch_one(ctx.data::<PgPool>()?).await?) «nAuthor»
    }
    async fn comment_count(&self, ctx: &Context<'_>) -> Result<i64> { «nCount»
        Ok(sqlx::query_scalar("SELECT count(*) FROM comments WHERE post_id = $1").bind(self.id).fetch_one(ctx.data::<PgPool>()?).await?) «nCount»
    }
    // ✅ Có DataLoader: thân hàm đổi thành «dl»
    //   ctx.data::<DataLoader<UserLoader>>()?.load_one(self.author_id).await «dl»
    //   ctx.data::<DataLoader<CountLoader>>()?.load_one(self.id).await.map(|n| n.unwrap_or(0)) «dl»
}

impl Loader<i64> for UserLoader { «batchUser»
    type Value = User;
    type Error = Arc<sqlx::Error>;
    async fn load(&self, ids: &[i64]) -> Result<HashMap<i64, User>, Self::Error> { // ids đã bỏ trùng «batchUser»
        let rows: Vec<User> = sqlx::query_as("SELECT id, name, avatar_url FROM users WHERE id = ANY($1)") «batchUser»
            .bind(ids).fetch_all(&self.0).await?;
        Ok(rows.into_iter().map(|u| (u.id, u)).collect()) // ghép theo key, thiếu → None «order»
    }
}
impl Loader<i64> for CountLoader { «batchCount»
    type Value = i64;
    type Error = Arc<sqlx::Error>;
    async fn load(&self, post_ids: &[i64]) -> Result<HashMap<i64, i64>, Self::Error> { «batchCount»
        let rows: Vec<(i64, i64)> = sqlx::query_as( «batchCount»
            "SELECT post_id, count(*) FROM comments WHERE post_id = ANY($1) GROUP BY post_id") «batchCount»
            .bind(post_ids).fetch_all(&self.0).await?;
        Ok(rows.into_iter().collect()) // thiếu → None → 0 «order»
    }
}

let schema = Schema::build(Query, EmptyMutation, EmptySubscription)
    .limit_depth(5) «rules»
    .limit_complexity(1000) // chi phí: #[graphql(complexity = "first * child_complexity")] «rules,cost»
    .extension(ApolloPersistedQueries::new(LruCacheStorage::new(1024))) // APQ: hash → query «apq»
    .finish();

async fn graphql(State(s): State<App>, req: GraphQLRequest) -> GraphQLResponse {
    let req = req.into_inner() // DataLoader MỚI cho mỗi request «perReq»
        .data(DataLoader::new(UserLoader(s.db.clone()), tokio::spawn)) «perReq»
        .data(DataLoader::new(CountLoader(s.db.clone()), tokio::spawn)); «perReq»
    s.schema.execute(req).await.into()
}
`,
  },
};

const REST: CodeFile['variants'] = {
  go: {
    file: 'rest.go',
    source: `// rest.go: cùng màn hình Trang chủ, làm bằng REST (chi + pgx, rút gọn xử lý lỗi)
app.Get("/posts", func(w http.ResponseWriter, r *http.Request) { «routes,posts»
	posts, _ := queryAll[Post](r.Context(), "SELECT * FROM posts ORDER BY id DESC LIMIT $1", r.URL.Query().Get("limit")) «routes,posts»
	w.Header().Set("Cache-Control", "public, max-age=30") // CDN, trình duyệt cache được «routes,posts,cache»
	json.NewEncoder(w).Encode(posts)                       // cả body, tags, updated_at… «routes,posts,full»
})
app.Get("/users/{id}", func(w http.ResponseWriter, r *http.Request) { «routes,user»
	u, _ := queryOne[User](r.Context(), "SELECT * FROM users WHERE id = $1", chi.URLParam(r, "id")) «routes,user,userSql»
	json.NewEncoder(w).Encode(u) «routes,user»
})
app.Get("/posts/{id}/comments", func(w http.ResponseWriter, r *http.Request) { «routes,comments»
	cs, _ := queryAll[Comment](r.Context(), "SELECT * FROM comments WHERE post_id = $1", chi.URLParam(r, "id")) «routes,comments»
	json.NewEncoder(w).Encode(cs) «routes,comments»
})
`,
  },
  node: {
    file: 'rest.ts',
    source: `// rest.ts: cùng màn hình Trang chủ, làm bằng REST (Express + pg-promise)
app.get("/posts", async (req, res) => { «routes,posts»
  const posts = await db.any("SELECT * FROM posts ORDER BY id DESC LIMIT $1", [req.query.limit]); «routes,posts»
  res.set("Cache-Control", "public, max-age=30");   // CDN, trình duyệt cache được «routes,posts,cache»
  res.json(posts);                                  // cả body, tags, updated_at… «routes,posts,full»
}); «routes,posts»
app.get("/users/:id", async (req, res) => «routes,user»
  res.json(await db.one("SELECT * FROM users WHERE id = $1", [req.params.id]))); «routes,user,userSql»
app.get("/posts/:id/comments", async (req, res) => «routes,comments»
  res.json(await db.any("SELECT * FROM comments WHERE post_id = $1", [req.params.id]))); «routes,comments»
`,
  },
  java: {
    file: 'RestApi.java',
    source: `// RestApi.java: cùng màn hình Trang chủ, làm bằng REST (Spring Boot + JdbcClient)
@RestController
@RequiredArgsConstructor
class RestApi {
  private final JdbcClient db;

  @GetMapping("/posts") «routes,posts»
  ResponseEntity<List<Post>> posts(@RequestParam int limit) { «routes,posts»
    var posts = db.sql("SELECT * FROM posts ORDER BY id DESC LIMIT ?").param(limit).query(Post.class).list(); «routes,posts»
    return ResponseEntity.ok().cacheControl(CacheControl.maxAge(Duration.ofSeconds(30)).cachePublic()) // CDN cache được «routes,posts,cache»
        .body(posts);                                // cả body, tags, updated_at… «routes,posts,full»
  }
  @GetMapping("/users/{id}") «routes,user»
  User user(@PathVariable long id) { «routes,user»
    return db.sql("SELECT * FROM users WHERE id = ?").param(id).query(User.class).single(); «routes,user,userSql»
  }
  @GetMapping("/posts/{id}/comments") «routes,comments»
  List<Comment> comments(@PathVariable long id) { «routes,comments»
    return db.sql("SELECT * FROM comments WHERE post_id = ?").param(id).query(Comment.class).list(); «routes,comments»
  }
}
`,
  },
  csharp: {
    file: 'Rest.cs',
    source: `// Rest.cs: cùng màn hình Trang chủ, làm bằng REST (ASP.NET Core minimal API + Dapper)
app.MapGet("/posts", async (int limit, NpgsqlConnection db, HttpResponse res) => «routes,posts»
{
    var posts = await db.QueryAsync<Post>("SELECT * FROM posts ORDER BY id DESC LIMIT @limit", new { limit }); «routes,posts»
    res.Headers.CacheControl = "public, max-age=30";   // CDN, trình duyệt cache được «routes,posts,cache»
    return posts;                                       // cả body, tags, updated_at… «routes,posts,full»
});
app.MapGet("/users/{id}", (long id, NpgsqlConnection db) => «routes,user»
    db.QuerySingleAsync<User>("SELECT * FROM users WHERE id = @id", new { id })); «routes,user,userSql»
app.MapGet("/posts/{id}/comments", (long id, NpgsqlConnection db) => «routes,comments»
    db.QueryAsync<Comment>("SELECT * FROM comments WHERE post_id = @id", new { id })); «routes,comments»
`,
  },
  rust: {
    file: 'rest.rs',
    source: `// rest.rs: cùng màn hình Trang chủ, làm bằng REST (axum + sqlx)
async fn posts(State(db): State<PgPool>, Query(q): Query<Limit>) -> ApiResult<impl IntoResponse> { «routes,posts»
    let posts: Vec<Post> = sqlx::query_as("SELECT * FROM posts ORDER BY id DESC LIMIT $1") «routes,posts»
        .bind(q.limit).fetch_all(&db).await?;
    Ok(([(CACHE_CONTROL, "public, max-age=30")],    // CDN, trình duyệt cache được «routes,posts,cache»
        Json(posts)))                                  // cả body, tags, updated_at… «routes,posts,full»
}
async fn user(State(db): State<PgPool>, Path(id): Path<i64>) -> ApiResult<Json<User>> { «routes,user»
    Ok(Json(sqlx::query_as("SELECT * FROM users WHERE id = $1").bind(id).fetch_one(&db).await?)) «routes,user,userSql»
}
async fn comments(State(db): State<PgPool>, Path(id): Path<i64>) -> ApiResult<Json<Vec<Comment>>> { «routes,comments»
    Ok(Json(sqlx::query_as("SELECT * FROM comments WHERE post_id = $1").bind(id).fetch_all(&db).await?)) «routes,comments»
}
// .route("/posts", get(posts)).route("/users/{id}", get(user)).route("/posts/{id}/comments", get(comments))
`,
  },
};

const CLIENT_JS = `// client.js: client (app di động / web) tự ghép dữ liệu cho màn hình
const posts = await get("/posts?limit=3");                       // đợt 1
const cards = await Promise.all(posts.map(async (p) => {        // đợt 2: 2 request / post
  const [author, comments] = await Promise.all([
    get(\`/users/\${p.author_id}\`),                              // cả email, phone, bio…
    get(\`/posts/\${p.id}/comments\`),                            // tải HẾT comment…
  ]);
  return { title: p.title, author, commentCount: comments.length }; // …chỉ để đếm
}));

// Cách sửa kiểu REST:
// 1) Endpoint riêng cho màn hình (BFF): GET /home-feed?limit=3
//    → [{ id, title, author: { name, avatarUrl }, commentCount }]
// 2) Sparse fieldsets + include: GET /posts?limit=3&fields=id,title&include=author
`;

const SRC: Record<string, string> = { 'schema.graphql': SCHEMA, 'client.js': CLIENT_JS };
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

/* ---------------- Dữ liệu cố định ---------------- */

const SCREEN: Panel = {
  title: 'Màn hình Trang chủ cần hiển thị',
  tone: 'app',
  lines: [
    L(' p1  Ra mắt v2     An     · 12 bình luận'),
    L(' p2  Tuyển BE      Bình   · 4 bình luận'),
    L(' p3  Postmortem    An     · 30 bình luận'),
    L(''),
    L('Mỗi thẻ: title + tên, avatar tác giả + số bình luận', 'app'),
    L('KHÔNG cần: body, tags, email, nội dung từng comment', 'muted'),
  ],
};

const TREE0: Record<string, TNode> = {
  feed: { text: 'Query.feed(first: 3)', st: 'idle' },
  p1: { text: 'Post p1', st: 'idle' },
  p2: { text: 'Post p2', st: 'idle' },
  p3: { text: 'Post p3', st: 'idle' },
  a1: { text: 'author', st: 'idle' },
  a2: { text: 'author', st: 'idle' },
  a3: { text: 'author', st: 'idle' },
  c1: { text: 'commentCount', st: 'idle' },
  c2: { text: 'commentCount', st: 'idle' },
  c3: { text: 'commentCount', st: 'idle' },
};

const PAY_POSTS: PayRow = { req: '/posts?limit=3', kb: '11.6', used: 'id, title', waste: 'body (3 × 3.8 KB), tags, updated_at…' };
const PAY_USERS: PayRow = { req: '/users/:id ×3', kb: '2.7', used: 'name, avatar', waste: 'email, phone, bio… (u7 tải 2 lần)' };
const PAY_COMM: PayRow = { req: '/posts/:id/comments ×3', kb: '18.4', used: '.length', waste: '46 comment đầy đủ' };

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const G = inputs.style !== 'rest';
  const DL = inputs.loader === true;
  const DEEP = inputs.scenario === 'deep';

  const r = recorder<S>({
    msgs: [],
    req: SCREEN,
    mode: 'none',
    tree: structuredClone(TREE0),
    pay: [],
    payHl: [],
    aux: null,
    stats: { http: 0, rt: 0, sql: 0, kb: 0 },
    verdict: null,
  });
  const s = r.state;
  let mid = 0;
  const send = (from: Lane, to: Lane, text: string, tone: Tone) => s.msgs.push({ id: `m${mid++}`, from, to, text, tone });
  const node = (id: string, text: string, st: NodeSt) => {
    s.tree[id] = { text, st };
  };

  /* ---------- Mở đầu chung ---------- */
  r.step({
    title: 'Màn hình Trang chủ cần gì?',
    note: (
      <>
        <p>
          App di động có màn hình Trang chủ: 3 bài viết mới nhất, mỗi thẻ hiện <b>tiêu đề</b>, <b>tên + avatar tác giả</b> và <b>số bình
          luận</b>. Dữ liệu nằm ở ba bảng Postgres: <code>posts</code>, <code>users</code>, <code>comments</code>.
        </p>
        <p>
          Câu hỏi của bài: lấy đúng chừng ấy dữ liệu cho màn hình này tốn bao nhiêu request, bao nhiêu câu SQL, bao nhiêu byte? Bài đang chạy
          kiểu <b>{G ? 'GraphQL' : 'REST'}</b>
          {G ? (DL ? ', có DataLoader' : ', chưa có DataLoader') : ''}.
        </p>
      </>
    ),
    code: G ? span('schema.graphql', 'query HomeFeed {', '    commentCount') : at('client.js', 'const posts = await get('),
    log: log.app(`kiểu API: ${G ? `GraphQL, DataLoader ${DL ? 'bật' : 'tắt'}` : 'REST'}${DEEP ? ', có truy vấn độc hại' : ''}`),
  });

  if (G) {
    /* ================= GraphQL ================= */
    r.step(
      {
        title: 'Schema: hợp đồng có kiểu',
        note: (
          <>
            <p>
              GraphQL bắt đầu từ <b>schema</b> viết bằng SDL: các type (<code>Post</code>, <code>User</code>), trường của chúng, và điểm vào{' '}
              <code>Query</code>. Dấu <code>!</code> nghĩa là không bao giờ null. Server chỉ có <b>một endpoint</b> (<code>/graphql</code>);
              thay vì nhiều URL, client gửi lên một câu truy vấn mô tả <b>hình dạng</b> dữ liệu nó muốn.
            </p>
            <p>
              Schema là tài liệu sống: công cụ (GraphiQL, codegen) đọc schema để gợi ý, kiểm tra kiểu và sinh type cho TypeScript/Swift/Kotlin.
            </p>
          </>
        ),
        code: span('schema.graphql', 'type Query {', 'friends(first: Int = 50)'),
        log: log.app('schema: Query.feed, Query.user, Post, User'),
      },
      (s) => {
        s.req = {
          title: 'Schema (rút gọn)',
          tone: 'dns',
          lines: [
            L('type Query { feed(first: Int): [Post!]!  user(id: ID!): User }', 'dns'),
            L('type Post  { id  title  body  author: User!  commentCount: Int! }', 'dns'),
            L('type User  { id  name  avatarUrl  email  friends(first): [User!]! }', 'dns'),
            L(''),
            L('!  = không bao giờ null   ·   [Post!]! = danh sách không null'),
            L('Client chỉ hỏi được những gì có trong schema', 'muted'),
          ],
        };
      },
    );

    r.step(
      {
        title: 'POST /graphql: một request, đúng các trường cần',
        note: (
          <>
            <p>
              App gửi <b>một</b> request <code>POST /graphql</code>, body là câu query <code>HomeFeed</code>. Câu query liệt kê đúng 5 trường
              màn hình cần: <code>id</code>, <code>title</code>, <code>author {'{ name avatarUrl }'}</code>, <code>commentCount</code>. Không có{' '}
              <code>body</code>, không có <code>email</code>: server sẽ không gửi chúng.
            </p>
            <p>
              Lồng <code>author</code> bên trong <code>feed</code> nghĩa là "lấy luôn tác giả của từng bài" trong cùng request: đó là cách
              GraphQL chữa <b>under-fetching</b> (phải gọi nhiều lần mới đủ dữ liệu).
            </p>
          </>
        ),
        code: at('schema.graphql', '# Trên dây: POST /graphql'),
        log: log.net('→ POST /graphql {"query":"query HomeFeed {…}"}'),
      },
      (s) => {
        send('c', 'api', 'POST /graphql (HomeFeed)', 'app');
        s.stats = { ...s.stats, http: 1, rt: 1 };
        s.req = {
          title: 'Client gửi: POST /graphql (operation HomeFeed)',
          tone: 'app',
          lines: [
            L('query HomeFeed {'),
            L('  feed(first: 3) {'),
            L('    id  title', 'app'),
            L('    author { name avatarUrl }', 'app'),
            L('    commentCount', 'app'),
            L('  } }'),
          ],
        };
      },
    );

    r.step(
      {
        title: 'Parse + validate trước khi chạy resolver nào',
        note: (
          <>
            <p>
              Server parse chuỗi query thành <b>AST</b>, rồi validate với schema: trường có tồn tại không, tham số đúng kiểu không. Thêm hai
              luật tự cài: <b>độ sâu</b> (tối đa 5) và <b>chi phí ước tính</b> (trần 1000). Query này sâu 2 tầng,
              chi phí khoảng 10: hợp lệ.
            </p>
            <p>
              Hình dạng của query chính là hình dạng của <b>cây thực thi</b> (bên phải): mỗi trường là một nút, mỗi nút có một hàm{' '}
              <b>resolver</b>. Chưa có câu SQL nào chạy.
            </p>
          </>
        ),
        code: 'resolvers:@rules',
        log: [log.app('parse → AST'), log.ok('validate: schema ✓ depth 2 ≤ 5 ✓ cost ≈ 10 ≤ 1000 ✓')],
      },
      (s) => {
        send('api', 'api', 'parse → AST → validate', 'kernel');
        s.mode = 'tree';
        s.aux = {
          title: 'Validation (chưa chạy resolver nào)',
          tone: 'ok',
          lines: [L('các trường có trong schema ✓    kiểu tham số ✓', 'ok'), L('depth 2 ≤ 5 ✓    cost ≈ 10 ≤ 1000 ✓', 'ok')],
        };
      },
    );

    r.step(
      {
        title: 'Resolver gốc Query.feed: 1 câu SQL',
        note: (
          <>
            <p>
              Thực thi bắt đầu từ gốc. Resolver <code>Query.feed</code> nhận <code>(parent, args, context, info)</code>; ở đây{' '}
              <code>args.first = 3</code>. Nó chạy một câu <code>SELECT … LIMIT 3</code> và trả về 3 dòng post (mỗi dòng có{' '}
              <code>author_id</code>, chưa có tác giả).
            </p>
            <p>
              Chú ý <code>min(first, 50)</code>: client tự đặt <code>first</code>, nên server phải chặn trần, nếu không ai đó hỏi{' '}
              <code>feed(first: 1000000)</code>.
            </p>
          </>
        ),
        code: 'resolvers:@feed',
        log: [log.app('SQL #1: SELECT id, title, author_id FROM posts … LIMIT 3'), log.ok('3 dòng: p1, p2, p3')],
      },
      (s) => {
        send('api', 'db', 'SELECT posts LIMIT 3', 'kernel');
        send('db', 'api', '3 dòng: p1, p2, p3', 'kernel');
        s.stats.sql = 1;
        node('feed', 'Query.feed(first: 3) → [p1, p2, p3]', 'done');
        s.aux = null;
      },
    );

    r.step(
      {
        title: 'Tầng Post: id, title là resolver mặc định',
        note: (
          <p>
            Với mỗi phần tử của danh sách, GraphQL chạy tiếp các trường con được hỏi. <code>id</code> và <code>title</code> không cần viết
            resolver: <b>resolver mặc định</b> chỉ đọc <code>post.id</code>, <code>post.title</code> từ object cha. Không I/O, gần như miễn
            phí. Rắc rối nằm ở các trường cần dữ liệu từ <b>bảng khác</b>.
          </p>
        ),
        code: 'resolvers:@default',
        log: log.app('Post.id, Post.title × 3: đọc thuộc tính, không I/O'),
      },
      () => {
        node('p1', 'p1: Ra mắt v2', 'done');
        node('p2', 'p2: Tuyển BE', 'done');
        node('p3', 'p3: Postmortem', 'done');
      },
    );

    if (!DL) {
      r.step(
        {
          title: 'author + commentCount của 3 post: mỗi cái tự gọi DB',
          note: (
            <>
              <p>
                GraphQL gọi resolver <code>author</code> và <code>commentCount</code> cho <b>từng</b> post, gần như cùng lúc. Mỗi resolver chỉ
                biết post của nó, nên mỗi cái tự chạy một câu SQL riêng. Đó là bản chất của resolver: độc lập, dễ viết, và{' '}
                <b>mù về hàng xóm</b>.
              </p>
              <p>6 lời gọi DB song song đang chờ, tranh nhau connection pool.</p>
            </>
          ),
          code: 'resolvers:@nAuthor,@nCount',
          log: log.warn('6 resolver gọi DB độc lập'),
        },
        () => {
          for (const i of [1, 2, 3]) {
            node(`a${i}`, 'author: chờ DB', 'run');
            node(`c${i}`, 'commentCount: chờ DB', 'run');
          }
          s.aux = {
            title: 'Không có DataLoader',
            tone: 'danger',
            lines: [L('author(p1), author(p2), author(p3)       → 3 câu SQL'), L('commentCount(p1), (p2), (p3)            → 3 câu SQL')],
          };
        },
      );
      r.step(
        {
          title: '3 câu SELECT users: user 7 bị lấy hai lần',
          note: (
            <p>
              Mỗi <code>author</code> chạy <code>SELECT * FROM users WHERE id = $1</code>. p1 và p3 cùng tác giả An (user 7), nhưng hai resolver
              không biết nhau nên <b>user 7 bị đọc hai lần</b>. Thêm nữa <code>SELECT *</code> kéo cả cột không ai hỏi.
            </p>
          ),
          code: 'resolvers:@nAuthor',
          log: [log.app('SQL #2: users id=7'), log.app('SQL #3: users id=9'), log.warn('SQL #4: users id=7 (lặp lại)')],
        },
        () => {
          send('api', 'db', 'SELECT users id=7', 'kernel');
          send('api', 'db', 'SELECT users id=9', 'kernel');
          send('api', 'db', 'SELECT users id=7 (lại)', 'danger');
          send('db', 'api', '3 dòng user', 'kernel');
          s.stats.sql = 4;
          node('a1', 'author: An (u7)', 'done');
          node('a2', 'author: Bình (u9)', 'done');
          node('a3', 'author: An (lặp)', 'dup');
        },
      );
      r.step(
        {
          title: 'Thêm 3 câu COUNT(*): tổng 7 câu SQL',
          note: (
            <p>
              Tương tự, mỗi <code>commentCount</code> chạy một <code>SELECT count(*)</code>. Tổng cộng: 1 câu cho danh sách + 3 câu tác giả + 3
              câu đếm = <b>7 câu SQL</b> cho một request. Client thấy mọi thứ gọn gàng, còn database thì không.
            </p>
          ),
          code: 'resolvers:@nCount',
          log: [log.app('SQL #5–7: count(*) comments WHERE post_id = p1, p2, p3')],
        },
        () => {
          send('api', 'db', 'COUNT comments p1', 'kernel');
          send('api', 'db', 'COUNT comments p2', 'kernel');
          send('api', 'db', 'COUNT comments p3', 'kernel');
          send('db', 'api', '12, 4, 30', 'kernel');
          s.stats.sql = 7;
          node('c1', 'commentCount: 12', 'done');
          node('c2', 'commentCount: 4', 'done');
          node('c3', 'commentCount: 30', 'done');
        },
      );
      r.step(
        {
          title: 'N+1 trong resolver: 1 + 2×N câu',
          note: (
            <>
              <p>
                Đây là <b>N+1 query</b> (bài <a href="#/lesson/n-plus-one">N+1</a>) nhưng ẩn kỹ hơn ORM: không có vòng lặp nào trong code của
                bạn, vòng lặp nằm trong <b>engine thực thi GraphQL</b>. Feed 20 bài là 41 câu; hỏi thêm <code>comments {'{ author }'}</code> lồng
                bên trong là nhân tiếp.
              </p>
              <p>
                Bật <b>DataLoader</b> trong Inputs để xem cách chữa: resolver vẫn viết từng cái một, nhưng câu SQL được gom lại.
              </p>
            </>
          ),
          code: 'resolvers:@n1,@nAuthor,@nCount',
          log: log.warn('N = 3 → 7 câu SQL; N = 20 → 41 câu'),
        },
        () => {
          s.aux = {
            title: 'Đếm câu SQL theo số post N',
            tone: 'danger',
            lines: [L('N = 3   → 1 + 3 + 3   = 7 câu'), L('N = 20  → 1 + 20 + 20 = 41 câu (lồng thêm tầng: ×N nữa)', 'danger')],
          };
          s.verdict = { text: 'N+1: 7 câu SQL', tone: 'danger' };
        },
      );
    } else {
      r.step(
        {
          title: 'author + commentCount gọi loader.load(): chưa gửi gì',
          note: (
            <>
              <p>
                GraphQL vẫn gọi <code>author</code> và <code>commentCount</code> cho từng post. Nhưng giờ resolver chỉ gọi{' '}
                <code>loader.load(7)</code> và nhận về một <b>Promise/future</b> (kết quả hứa trả sau). DataLoader <b>chưa chạy SQL</b>: nó ghi key vào hàng chờ.
              </p>
              <p>
                Cả 6 lời gọi <code>load()</code> xảy ra trong <b>cùng một lượt</b> engine duyệt tầng Post (gọi resolver của mọi post trước, rồi mới chờ kết quả). Key 7
                xuất hiện hai lần, DataLoader nhớ là chỉ cần lấy một lần.
              </p>
            </>
          ),
          code: 'resolvers:@dl',
          log: [log.app('user.load(7), user.load(9), user.load(7)'), log.app('commentCount.load(p1), load(p2), load(p3)')],
        },
        () => {
          node('a1', 'author ⏳ load(7)', 'wait');
          node('a2', 'author ⏳ load(9)', 'wait');
          node('a3', 'author ⏳ load(7)', 'wait');
          node('c1', 'commentCount ⏳ p1', 'wait');
          node('c2', 'commentCount ⏳ p2', 'wait');
          node('c3', 'commentCount ⏳ p3', 'wait');
          s.aux = {
            title: 'DataLoader: hàng chờ của lượt hiện tại',
            tone: 'dns',
            lines: [L('user.load:          7, 9, 7  → key duy nhất [7, 9]', 'dns'), L('commentCount.load:  p1, p2, p3', 'dns')],
          };
        },
      );
      r.step(
        {
          title: 'Hết lượt: mỗi loader gọi batch function MỘT lần',
          note: (
            <>
              <p>
                Khi engine đã gọi xong resolver của cả tầng, DataLoader gọi <b>batch function</b> (Node: hẹn bằng <code>process.nextTick</code>; Spring,
                Hot Chocolate: engine dispatch sau mỗi tầng; Go dataloadgen, async-graphql: gom trong một cửa sổ vài ms) với toàn bộ key đã gom: <code>user([7, 9])</code> và <code>commentCount([p1, p2, p3])</code>.
              </p>
              <p>
                Mỗi batch là <b>một</b> câu SQL: <code>WHERE id = ANY($1)</code> cho user, <code>GROUP BY post_id</code> cho số bình luận. Gom theo
                lượt thực thi nên gần như không thêm độ trễ.
              </p>
            </>
          ),
          code: 'resolvers:@batchUser,@batchCount',
          log: [log.app('SQL #2: SELECT … FROM users WHERE id = ANY([7,9])'), log.app('SQL #3: SELECT post_id, count(*) … GROUP BY post_id')],
        },
        () => {
          send('api', 'db', 'users WHERE id = ANY([7,9])', 'dns');
          send('api', 'db', 'comments GROUP BY post_id', 'dns');
          s.stats.sql = 3;
          s.aux = {
            title: 'Tick kết thúc → dispatch',
            tone: 'dns',
            lines: [L('user batch([7, 9])               → 1 câu SQL', 'dns'), L('commentCount batch([p1, p2, p3])  → 1 câu SQL', 'dns')],
          };
        },
      );
      r.step(
        {
          title: 'Trả kết quả về đúng thứ tự key',
          note: (
            <>
              <p>
                Batch function phải trả về mảng <b>cùng độ dài, cùng thứ tự</b> với mảng key. Database không hứa thứ tự dòng, nên code dựng{' '}
                map theo id rồi ghép lại theo danh sách key (Spring <code>@BatchMapping</code>, Hot Chocolate, async-graphql nhận thẳng map key →
                giá trị và tự ghép). Key không có dữ liệu thì trả <code>null</code> (hoặc 0 với số đếm),
                không được bỏ qua.
              </p>
              <p>
                DataLoader trả kết quả cho từng lời gọi đang chờ: <code>load(7)</code> lần thứ hai nhận cùng object An từ cache <b>trong request</b>.
              </p>
            </>
          ),
          code: 'resolvers:@order',
          log: log.ok('user → [An, Bình]; commentCount → [12, 4, 30]'),
        },
        () => {
          send('db', 'api', '2 user: An, Bình', 'kernel');
          send('db', 'api', '3 count: 12, 4, 30', 'kernel');
          node('a1', 'author: An (u7)', 'done');
          node('a2', 'author: Bình (u9)', 'done');
          node('a3', 'author: An (cache)', 'done');
          node('c1', 'commentCount: 12', 'done');
          node('c2', 'commentCount: 4', 'done');
          node('c3', 'commentCount: 30', 'done');
          s.aux = {
            title: 'Map kết quả về key',
            tone: 'ok',
            lines: [L('ids [7, 9]        → [An, Bình]        (load(7) lần 2: cache)', 'ok'), L('postIds [p1,p2,p3] → [12, 4, 30]', 'ok')],
          };
        },
      );
      r.step(
        {
          title: '3 hay 300 post: vẫn 3 câu SQL',
          note: (
            <p>
              Với DataLoader, số câu SQL tỉ lệ với <b>số tầng</b> của query chứ không theo số phần tử: feed 300 bài vẫn là 1 + 1 + 1. Hỏi thêm
              tầng <code>comments {'{ author }'}</code> chỉ thêm 2 câu. Tắt DataLoader trong Inputs để so sánh với 7 câu (và 41 câu khi N = 20).
            </p>
          ),
          code: 'resolvers:@perReq',
          log: log.ok('N = 3 → 3 câu SQL; N = 300 → vẫn 3 câu'),
        },
        () => {
          s.aux = {
            title: 'Đếm câu SQL theo số post N',
            tone: 'ok',
            lines: [L('N = 3 hay N = 300 → 1 + 1 + 1 = 3 câu', 'ok'), L('mỗi tầng lồng thêm: +1 câu, không phải +N')],
          };
          s.verdict = { text: 'batch: 3 câu SQL', tone: 'ok' };
        },
      );
    }

    r.step(
      {
        title: 'Ghép response đúng hình dạng query',
        note: (
          <>
            <p>
              Khi mọi nút trong cây xong, engine ghép kết quả theo đúng hình dạng câu query, trong khoá <code>data</code>. Response chỉ khoảng{' '}
              <b>0.5 KB</b> (ước lượng), không thừa trường nào. Một request, một round-trip qua mạng di động.
            </p>
          </>
        ),
        code: span('schema.graphql', 'query HomeFeed {', '    commentCount'),
        log: log.ok('← 200 {"data":{"feed":[…3 post]}} ~0.5 KB'),
      },
      (s) => {
        send('api', 'c', '200 {data: feed[3]} 0.5 KB', 'ok');
        s.stats.kb = 0.5;
        s.aux = null;
        s.req = {
          title: 'Response: đúng hình dạng câu query',
          tone: 'ok',
          lines: [
            L('{ "data": { "feed": ['),
            L('  { "id": "p1", "title": "Ra mắt v2",', 'ok'),
            L('    "author": { "name": "An", "avatarUrl": "…/7.png" },', 'ok'),
            L('    "commentCount": 12 },', 'ok'),
            L('  { "id": "p2", … }, { "id": "p3", … }'),
            L('] } }'),
          ],
        };
        s.verdict = { text: `1 request · 0.5 KB · ${DL ? '3' : '7'} câu SQL`, tone: DL ? 'ok' : 'danger' };
      },
    );

    r.step(
      {
        title: 'Lỗi một phần: HTTP 200 nhưng có "errors"',
        note: (
          <>
            <p>
              Giả sử câu đếm bình luận của p2 bị timeout. GraphQL không ném cả request: nó đặt trường lỗi thành <code>null</code> và thêm mục vào
              mảng <code>errors</code> kèm <code>path</code>. Response thường vẫn là <b>HTTP 200</b>, nên monitoring chỉ nhìn status code sẽ
              không thấy lỗi.
            </p>
            <p>
              Bẫy: <code>commentCount: Int!</code> không được null, nên null <b>nổi lên</b> nút cha gần nhất cho phép null. <code>Post!</code>{' '}
              và <code>[Post!]!</code> cũng không cho, kết quả cả <code>data</code> thành null: một con số phụ làm hỏng cả màn hình. Trường có
              thể lỗi riêng lẻ nên để nullable.
            </p>
          </>
        ),
        code: at('schema.graphql', 'commentCount: Int!'),
        log: log.warn('giả sử: commentCount(p2) timeout → null nổi lên tới data'),
      },
      (s) => {
        node('c2', 'commentCount: lỗi', 'err');
        s.aux = {
          title: 'Nếu commentCount(p2) lỗi (Int! không null)',
          tone: 'danger',
          lines: [L('{ "data": null,', 'danger'), L('  "errors":[{"message":"db timeout","path":["feed",1,"commentCount"]}] }', 'danger')],
        };
      },
    );

    r.step(
      {
        title: 'Cache HTTP: mọi thứ là POST /graphql',
        note: (
          <>
            <p>
              Với REST, <code>GET /posts</code> có URL riêng và <code>Cache-Control</code>: CDN, proxy, trình duyệt cache miễn phí (bài{' '}
              <a href="#/lesson/http-caching">HTTP caching</a>). Với GraphQL, mọi truy vấn đi tới <b>cùng một URL</b>, nội dung nằm trong{' '}
              <b>body POST</b>: tầng cache HTTP không có khoá để cache.
            </p>
            <p>
              Cách chữa phổ biến: <b>persisted query</b>. Client gửi <code>sha256</code> của câu query thay cho cả câu, qua <code>GET</code>.
              URL giờ ổn định (hash + variables), CDN cache được. Ngoài ra client như Apollo Client/Relay có cache chuẩn hoá theo{' '}
              <code>__typename + id</code>.
            </p>
          </>
        ),
        code: at('schema.graphql', '# APQ: GET /graphql'),
        log: [log.warn('POST /graphql: CDN không cache'), log.ok('GET /graphql?…sha256Hash=9c1f… → CDN cache được')],
      },
      (s) => {
        node('c2', 'commentCount: 4', 'done');
        send('c', 'api', 'GET /graphql?hash=9c1f…', 'net');
        send('api', 'c', '200 Cache-Control: 30s', 'net');
        s.aux = null;
        s.req = {
          title: 'Vì sao khó cache, và persisted query',
          tone: 'net',
          lines: [
            L('POST /graphql   body: {"query":"query HomeFeed {…}"}', 'danger'),
            L('→ URL luôn là /graphql, nội dung nằm trong body'),
            L(''),
            L('GET /graphql?extensions={"persistedQuery":', 'net'),
            L('     {"version":1,"sha256Hash":"9c1f…"}}&variables={}', 'net'),
            L('→ GET + URL ổn định → CDN cache theo Cache-Control', 'ok'),
          ],
        };
      },
    );

    r.step(
      {
        title: 'Persisted query còn là danh sách cho phép',
        note: (
          <>
            <p>
              Có hai kiểu. <b>APQ</b> (automatic): server không biết hash thì trả lỗi <code>PersistedQueryNotFound</code>, client gửi lại cả câu
              query để đăng ký; tiết kiệm băng thông nhưng ai cũng đăng ký được, nên không phải lớp bảo vệ.
            </p>
            <p>
              <b>Persisted query dạng allowlist</b> (trusted documents): lúc build app, trích mọi câu query ra, đăng ký hash với server.
              Production chỉ chạy hash đã đăng ký; câu query lạ bị từ chối. Với API chỉ phục vụ app của chính mình, đây là cách chặn truy vấn độc
              hại mạnh nhất.
            </p>
          </>
        ),
        code: 'resolvers:@apq',
        log: log.app('build: trích query → hash → đăng ký; prod: hash lạ → từ chối'),
      },
      (s) => {
        s.aux = {
          title: 'Allowlist (trusted documents)',
          tone: 'ok',
          lines: [L('build app: trích mọi query → sha256 → đăng ký với server'), L('production: chỉ chạy hash đã đăng ký, query lạ → 400', 'ok')],
        };
      },
    );

    if (DEEP) {
      r.step(
        {
          title: 'Kẻ xấu gửi truy vấn lồng 6 tầng',
          note: (
            <>
              <p>
                API public, không dùng allowlist. Ai đó gửi query <code>Boom</code>: user 7, bạn của user 7, bạn của bạn… lồng 5 lần{' '}
                <code>friends</code>. Câu query chỉ khoảng 100 byte, hoàn toàn hợp lệ theo schema.
              </p>
              <p>Với REST, không có cách nào yêu cầu chừng ấy dữ liệu bằng một request. Với GraphQL, client quyết định hình dạng, kể cả client xấu.</p>
            </>
          ),
          code: span('schema.graphql', 'query Boom {', 'friends { friends { friends { friends { friends { name }'),
          log: log.warn('→ POST /graphql (operation Boom, ~100 byte)'),
        },
        (s) => {
          send('c', 'api', 'POST /graphql (Boom)', 'danger');
          s.aux = null;
          s.verdict = null;
          s.req = {
            title: 'Truy vấn độc hại (hợp lệ theo schema)',
            tone: 'danger',
            lines: [
              L('query Boom {'),
              L('  user(id: 7) {'),
              L('    friends { friends { friends {', 'danger'),
              L('      friends { friends { name } } } } }', 'danger'),
              L('  }'),
              L('}'),
            ],
          };
        },
      );
      r.step(
        {
          title: 'Nếu chạy thật: khoảng 319 triệu object',
          note: (
            <>
              <p>
                Mỗi tầng <code>friends</code> mặc định trả 50 người. Tầng 5 có 50⁵ ≈ <b>312 triệu</b> nút; response vài GB. Một request làm treo
                CPU của server và dội vào DB. DataLoader không cứu được: nó gom câu SQL, nhưng khối lượng dữ liệu vẫn vậy.
              </p>
              <p>Vì vậy câu query phải được <b>chấm điểm trước khi chạy</b>, ở bước validate.</p>
            </>
          ),
          code: at('schema.graphql', 'friends(first: Int = 50)'),
          log: log.warn('ước tính: 1 + 50 + 50² + … + 50⁵ ≈ 318.877.551 object'),
        },
        (s) => {
          s.mode = 'deep';
        },
      );
      r.step(
        {
          title: 'depthLimit: độ sâu 6 > 5 → 400, không chạy resolver nào',
          note: (
            <>
              <p>
                Luật giới hạn độ sâu 5 (trường gốc là tầng 0) duyệt AST: trường{' '}
                <code>name</code> nằm ở tầng 6. Validate thất bại, server trả <b>400</b> ngay, <b>0 câu SQL</b>. Chi phí cho server chỉ là parse
                vài trăm byte.
              </p>
            </>
          ),
          code: 'resolvers:@rules',
          log: [log.app('validate Boom: depth = 6'), log.ok('← 400 GRAPHQL_VALIDATION_FAILED (depth 6 > 5)')],
        },
        (s) => {
          send('api', 'api', 'validate: depth 6 > 5', 'danger');
          send('api', 'c', '400 depth limit', 'ok');
          s.aux = {
            title: 'Validation của Boom',
            tone: 'danger',
            lines: [L('depth = 6 > 5 ✗  → từ chối trước khi thực thi', 'danger'), L('câu SQL đã chạy: 0', 'ok')],
          };
          s.verdict = { text: 'Boom bị chặn: 0 SQL', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Độ sâu chưa đủ: chấm chi phí theo first',
          note: (
            <>
              <p>
                Query nông nhưng rộng cũng nguy hiểm: <code>feed(first: 50) {'{ author { friends(first: 50) { name } } }'}</code> chỉ sâu 3
                nhưng ra 2.500 nút. Vì vậy cần thêm <b>phân tích chi phí</b>: mỗi trường danh sách nhân chi phí với <code>first</code>, cộng
                dồn, so với trần (ví dụ 1000). HomeFeed tốn khoảng 10; Boom tốn khoảng 319 triệu.
              </p>
              <p>
                Thêm các lớp khác: trần <code>first</code> trong resolver, timeout cho mỗi request, giới hạn số alias, và rate limit theo{' '}
                <b>điểm chi phí</b> thay vì theo số request (GitHub GraphQL API tính rate limit theo điểm mỗi giờ).
              </p>
            </>
          ),
          code: 'resolvers:@cost',
          log: log.ok('cost(HomeFeed) ≈ 10 ✓   cost(Boom) ≈ 3.2e8 ✗'),
        },
        (s) => {
          s.aux = {
            title: 'Chi phí ước tính = Σ tích các first trên đường đi',
            tone: 'dns',
            lines: [L('HomeFeed: 1 + 3 + 3 + 3 ≈ 10 ≤ 1000 ✓', 'ok'), L('Boom: 1 + 50 + 50² + … + 50⁵ ≈ 318.877.551 ✗', 'danger')],
          };
        },
      );
    }
  } else {
    /* ================= REST ================= */
    r.step(
      {
        title: 'REST: mỗi tài nguyên một URL',
        note: (
          <>
            <p>
              API REST có ba endpoint, mỗi cái trả về <b>toàn bộ biểu diễn</b> của một tài nguyên: danh sách post, một user, danh sách comment
              của một post. Hình dạng response do <b>server</b> quyết định khi viết endpoint, không phải client.
            </p>
            <p>
              Thiết kế này đơn giản, dễ cache và dễ hiểu (bài <a href="#/lesson/rest-api-design">Thiết kế REST API</a>). Vấn đề xuất hiện khi
              một màn hình cần dữ liệu <b>cắt ngang</b> nhiều tài nguyên.
            </p>
          </>
        ),
        code: 'rest:@routes',
        log: log.app('GET /posts, GET /users/:id, GET /posts/:id/comments'),
      },
      (s) => {
        s.mode = 'payload';
        s.req = {
          title: 'Các endpoint có sẵn',
          tone: 'kernel',
          lines: [
            L('GET /posts?limit=N         → [Post] đầy đủ', 'kernel'),
            L('GET /users/:id             → User đầy đủ', 'kernel'),
            L('GET /posts/:id/comments    → [Comment] đầy đủ', 'kernel'),
            L(''),
            L('Hình dạng response do SERVER quyết định'),
          ],
        };
      },
    );

    r.step(
      {
        title: 'Đợt 1: GET /posts?limit=3',
        note: (
          <p>
            App gọi <code>GET /posts?limit=3</code>. Server chạy một câu <code>SELECT *</code> và trả 3 post đầy đủ, khoảng <b>11.6 KB</b> (ước
            lượng). Một round-trip qua 4G: thường 50–150 ms chỉ riêng đường truyền.
          </p>
        ),
        code: 'rest:@posts',
        log: [log.net('→ GET /posts?limit=3'), log.app('SQL #1: SELECT * FROM posts … LIMIT 3'), log.net('← 200 [3 post] 11.6 KB')],
      },
      (s) => {
        send('c', 'api', 'GET /posts?limit=3', 'app');
        send('api', 'db', 'SELECT * FROM posts', 'kernel');
        send('db', 'api', '3 dòng đầy đủ', 'kernel');
        send('api', 'c', '200 [3 post] 11.6 KB', 'app');
        s.stats = { http: 1, rt: 1, sql: 1, kb: 11.6 };
        s.pay = [PAY_POSTS];
      },
    );

    r.step(
      {
        title: 'Over-fetching: tải cả body của 3 bài',
        note: (
          <>
            <p>
              Màn hình chỉ cần <code>title</code>, nhưng mỗi post kèm <code>body</code> (~3.8 KB), <code>tags</code>, <code>updated_at</code>…
              Đó là <b>over-fetching</b>: tải nhiều hơn cần. Trên mạng di động, byte thừa là thời gian, pin và tiền 4G của người dùng.
            </p>
            <p>Endpoint được viết một lần cho mọi màn hình (web chi tiết bài, admin, app), nên nó trả "mọi thứ có thể ai đó cần".</p>
          </>
        ),
        code: 'rest:@full',
        log: log.warn('dùng: id, title, author_id · thừa: body, tags, updated_at'),
      },
      (s) => {
        s.payHl = [0];
      },
    );

    r.step(
      {
        title: 'Under-fetching: vẫn thiếu tác giả và số bình luận',
        note: (
          <>
            <p>
              Post chỉ có <code>author_id</code>, không có tên tác giả; không có số bình luận. App phải gọi thêm, và chỉ biết cần gọi gì{' '}
              <b>sau khi</b> đợt 1 về. Đó là <b>under-fetching</b>: một request không đủ, phải gọi nối tiếp thành "thác nước" (waterfall).
            </p>
          </>
        ),
        code: span('client.js', 'const cards = await Promise.all', 'get(`/posts/${p.id}/comments`)'),
        log: log.warn('thiếu author.name, commentCount → cần đợt 2'),
      },
      (s) => {
        s.payHl = [];
        s.aux = {
          title: 'Đợt 1 về rồi mới biết đợt 2 gọi gì',
          tone: 'danger',
          lines: [L('post.author_id = 7, 9, 7   → cần GET /users/:id'), L('không có commentCount   → cần GET /posts/:id/comments')],
        };
      },
    );

    r.step(
      {
        title: 'Đợt 2: 3 × GET /users/:id',
        note: (
          <p>
            Mỗi thẻ bài gọi tác giả của mình. Client ngây thơ gọi cả <code>/users/7</code> hai lần (p1 và p3 cùng tác giả). Các request chạy song
            song (HTTP/2 multiplex trên một kết nối), nhưng mỗi cái vẫn là một lượt auth, log, parse JSON và một câu SQL ở server.
          </p>
        ),
        code: at('client.js', 'get(`/users/'),
        log: [log.net('→ GET /users/7, /users/9, /users/7'), log.app('SQL #2–4: SELECT * FROM users WHERE id = …')],
      },
      (s) => {
        send('c', 'api', 'GET /users/7', 'app');
        send('c', 'api', 'GET /users/9', 'app');
        send('c', 'api', 'GET /users/7 (lại)', 'danger');
        send('api', 'db', 'SELECT users × 3', 'kernel');
        s.stats = { ...s.stats, http: 4, rt: 2, sql: 4 };
        s.aux = null;
      },
    );

    r.step(
      {
        title: '…và 3 × GET /posts/:id/comments',
        note: (
          <p>
            Cùng lúc, mỗi thẻ gọi danh sách comment của bài. Tổng cộng đợt 2 có <b>6 request</b>. Ở phía server: 6 câu SQL, mỗi request một câu.
          </p>
        ),
        code: at('client.js', 'get(`/posts/${p.id}/comments`)'),
        log: [log.net('→ GET /posts/p1|p2|p3/comments'), log.app('SQL #5–7: SELECT * FROM comments WHERE post_id = …')],
      },
      (s) => {
        send('c', 'api', 'GET /posts/p1/comments', 'app');
        send('c', 'api', 'GET /posts/p2/comments', 'app');
        send('c', 'api', 'GET /posts/p3/comments', 'app');
        send('api', 'db', 'SELECT comments × 3', 'kernel');
        s.stats = { ...s.stats, http: 7, sql: 7 };
      },
    );

    r.step(
      {
        title: 'Response về: user đầy đủ, comment đầy đủ',
        note: (
          <p>
            Server trả 3 user đầy đủ (~2.7 KB) và 3 danh sách comment (~18.4 KB, tổng 46 comment). App giờ mới đủ dữ liệu để vẽ màn hình. Tổng tải
            về khoảng <b>32.7 KB</b> (ước lượng) cho một màn hình mà phần hiển thị chỉ cần khoảng 0.5 KB.
          </p>
        ),
        code: 'rest:@user,@comments',
        log: [log.net('← 200 user × 3 (2.7 KB)'), log.net('← 200 comments × 3 (18.4 KB)')],
      },
      (s) => {
        send('db', 'api', '3 user + 46 comment', 'kernel');
        send('api', 'c', '200 user × 3 (2.7 KB)', 'app');
        send('api', 'c', '200 comments × 3 (18.4 KB)', 'app');
        s.stats.kb = 32.7;
        s.pay = [PAY_POSTS, PAY_USERS, PAY_COMM];
      },
    );

    r.step(
      {
        title: 'Over-fetching còn là lộ dữ liệu',
        note: (
          <p>
            <code>GET /users/:id</code> trả <code>SELECT *</code>: có cả <code>email</code>, <code>phone</code>, địa chỉ. App không hiển thị,
            nhưng ai mở proxy (Charles, mitmproxy) trên điện thoại của chính mình là thấy email của <b>mọi tác giả</b>. OWASP API Top 10 gọi đây
            là <i>Broken Object Property Level Authorization</i>: trả thuộc tính mà người gọi không được phép xem. Chọn cột tường minh, có DTO
            riêng cho từng mức quyền.
          </p>
        ),
        code: 'rest:@userSql',
        log: log.warn('response /users/7 chứa email, phone của tác giả'),
      },
      (s) => {
        s.payHl = [1];
      },
    );

    r.step(
      {
        title: 'Tải 46 comment chỉ để lấy .length',
        note: (
          <p>
            Trường hợp tệ nhất: app tải toàn bộ comment (nội dung, người viết, thời gian) chỉ để đếm. Bài có 5.000 comment thì một thẻ trên Trang
            chủ kéo về vài MB. Cách sửa trong REST là thêm <code>comment_count</code> vào biểu diễn của post, hoặc một endpoint đếm. Mỗi màn hình
            mới lại cần một thay đổi phía server.
          </p>
        ),
        code: at('client.js', 'commentCount: comments.length'),
        log: log.warn('18.4 KB comment → dùng mỗi .length'),
      },
      (s) => {
        s.payHl = [2];
      },
    );

    r.step(
      {
        title: 'Tổng: 7 request, 2 đợt round-trip, 32.7 KB',
        note: (
          <>
            <p>
              Màn hình vẽ xong sau <b>2 đợt round-trip</b> nối tiếp (đợt 2 phụ thuộc đợt 1) với <b>7 HTTP request</b>. RTT 4G khoảng 100 ms thì
              riêng mạng đã tốn trên 200 ms, chưa kể thời gian server. Với HTTP/1.1 (tối đa ~6 kết nối mỗi host trên trình duyệt) còn có thể phải
              xếp hàng.
            </p>
          </>
        ),
        code: span('client.js', 'const posts = await get("/posts?limit=3")', '}));'),
        log: log.warn('7 request · 2 đợt · 32.7 KB (cần ~0.5 KB)'),
      },
      (s) => {
        s.payHl = [];
        s.aux = {
          title: 'Thác nước (waterfall)',
          tone: 'danger',
          lines: [L('đợt 1: /posts ─────► đợt 2: 3 × /users + 3 × /comments (song song)'), L('cần ≈ 0.5 KB, tải ≈ 32.7 KB (gấp khoảng 65 lần)', 'danger')],
        };
        s.verdict = { text: '7 request · 32.7 KB', tone: 'danger' };
      },
    );

    r.step(
      {
        title: 'N+1 vẫn ở đó, chỉ chuyển sang client',
        note: (
          <p>
            Ở server có 7 câu SQL, y hệt GraphQL chưa có DataLoader. Khác biệt: ở REST, 7 câu nằm ở 7 HTTP request riêng, server không thể gom
            chúng lại; N+1 giờ là <b>N+1 request qua mạng</b>, đắt hơn N+1 câu SQL trong cùng datacenter rất nhiều.
          </p>
        ),
        code: at('client.js', 'const cards = await Promise.all'),
        log: log.warn('7 HTTP request → 7 câu SQL, server không gom được'),
      },
      (s) => {
        s.aux = {
          title: 'N+1 phía client',
          tone: 'danger',
          lines: [L('N = 3 post  → 1 + 3 + 3 = 7 HTTP request'), L('N = 20 post → 41 HTTP request, mỗi cái một lượt auth + log + SQL', 'danger')],
        };
      },
    );

    r.step(
      {
        title: 'Sửa kiểu REST: endpoint cho màn hình (BFF)',
        note: (
          <>
            <p>
              REST không bất lực. Cách 1: thêm endpoint riêng <code>GET /home-feed?limit=3</code> trả đúng hình dạng màn hình cần (mô hình{' '}
              <b>Backend for Frontend</b>, bài <a href="#/lesson/api-gateway">API gateway &amp; BFF</a>). Server join trong một chỗ: 1 request,
              ~0.5 KB, 3 câu SQL.
            </p>
            <p>
              Cách 2: <b>sparse fieldsets</b> và <b>include</b> (chuẩn JSON:API): <code>?fields=id,title&amp;include=author</code>. Đổi lại: mỗi
              màn hình mới là một thay đổi backend, và các tham số đó dần trở thành một ngôn ngữ truy vấn tự chế. Khi tới mức đó, GraphQL là lựa
              chọn có chuẩn.
            </p>
          </>
        ),
        code: span('client.js', '// Cách sửa kiểu REST:', '// 2) Sparse fieldsets'),
        log: [log.net('→ GET /home-feed?limit=3'), log.ok('← 200 ~0.5 KB (đúng hình dạng màn hình)')],
      },
      (s) => {
        send('c', 'api', 'GET /home-feed?limit=3', 'ok');
        send('api', 'c', '200 ~0.5 KB', 'ok');
        s.aux = {
          title: 'Sau khi thêm /home-feed',
          tone: 'ok',
          lines: [L('1 request · 1 round-trip · ~0.5 KB', 'ok'), L('giá: thêm một endpoint cho mỗi màn hình / mỗi loại client')],
        };
      },
    );

    r.step(
      {
        title: 'Điểm mạnh của REST: cache HTTP miễn phí',
        note: (
          <p>
            <code>GET /posts?limit=3</code> có URL riêng và <code>Cache-Control: public, max-age=30</code>. Trong 30 giây, app, proxy hay CDN
            trả luôn bản đã lưu, request không tới server. Sau đó <code>ETag</code> + <code>If-None-Match</code> cho phép trả <code>304</code>{' '}
            không body. Đây là thứ GraphQL phải tốn công mới có (đổi Inputs sang GraphQL để xem).
          </p>
        ),
        code: 'rest:@cache',
        log: log.ok('GET /posts?limit=3 lần 2 → cache HIT (max-age=30)'),
      },
      (s) => {
        send('c', 'c', 'cache HIT /posts (max-age=30)', 'ok');
        s.aux = {
          title: 'Cache HTTP theo URL',
          tone: 'ok',
          lines: [L('GET /posts?limit=3  → khoá cache = URL', 'ok'), L('CDN, proxy, app đều cache được, không cần code thêm')],
        };
      },
    );

    if (DEEP) {
      r.step(
        {
          title: 'Truy vấn lồng sâu? REST không cho phép',
          note: (
            <p>
              Kẻ xấu không thể yêu cầu "bạn của bạn của bạn…" trong một request REST: mỗi endpoint có chi phí gần như cố định, do server quyết.
              Cách tấn công còn lại là gọi thật nhiều lần, và rate limit theo IP/user xử lý được (bài{' '}
              <a href="#/lesson/rate-limiting">Rate limiting</a>). Đổi sang GraphQL để xem vì sao GraphQL cần giới hạn độ sâu và chi phí.
            </p>
          ),
          code: 'rest:@routes',
          log: log.ok('REST: chi phí mỗi endpoint cố định → rate limit theo request là đủ'),
        },
        (s) => {
          s.aux = {
            title: 'Bề mặt tấn công',
            tone: 'ok',
            lines: [L('REST: client chỉ chọn endpoint + tham số', 'ok'), L('GraphQL: client chọn cả hình dạng → cần depth/cost limit')],
          };
        },
      );
    }
  }

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: G ? `Tổng kết: GraphQL ${DL ? 'có' : 'không'} DataLoader` : 'Tổng kết: REST cho màn hình nhiều tài nguyên',
      note: (
        <>
          <p>
            {G
              ? `Một request, đúng trường cần, ~0.5 KB. Cái giá chuyển vào server: ${DL ? 'DataLoader gom các load() trong một tick thành 3 câu SQL' : 'resolver độc lập sinh N+1 (7 câu SQL) nếu không có DataLoader'}; cache HTTP khó hơn (cần persisted query); và phải giới hạn độ sâu, chi phí vì client tự chọn hình dạng truy vấn.`
              : 'REST đơn giản và cache HTTP rất tốt, nhưng màn hình cắt ngang nhiều tài nguyên gây over-fetching (32.7 KB thay vì 0.5 KB) và under-fetching (7 request, 2 đợt). Sửa bằng endpoint BFF hoặc sparse fieldsets.'}
          </p>
          <p>
            Thử đổi <b>Kiểu API</b>, bật/tắt <b>DataLoader</b> và chọn kịch bản <b>truy vấn độc hại</b> để so sánh số request, số câu SQL và
            số byte ở thanh dưới.
          </p>
        </>
      ),
      log: log.ok(`kết quả: ${s.stats.http} request · ${s.stats.sql} câu SQL · ${s.stats.kb} KB`),
    },
    (s) => {
      s.payHl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX: Record<Lane, number> = { c: 72, api: 222, db: 372 };
const TOP = 104;
const ROW = 30;
const WIN = 11;
const RX = 456;
const RW = 490;

const mono11: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '15px', whiteSpace: 'pre', overflow: 'hidden' };

const ST_TONE: Record<NodeSt, Tone> = { idle: 'muted', run: 'app', wait: 'dns', done: 'ok', dup: 'danger', err: 'danger' };

function TreeNode({ x, y, w, n }: { x: number; y: number; w: number; n: TNode }) {
  return (
    <Box x={x} y={y} w={w} h={32} tone={ST_TONE[n.st]} dim={n.st === 'idle'} dashed={n.st === 'wait'} active={n.st === 'run'} rx={8}>
      <text x={10} y={21} className={`label tone-${ST_TONE[n.st]} tone-text`} fontSize={14}>
        {n.text}
      </text>
    </Box>
  );
}

function Tree({ t }: { t: Record<string, TNode> }) {
  const cols = [0, 1, 2].map((i) => RX + 4 + i * 162);
  const FY = 164;
  const PY = 214;
  const AY = 266;
  const CY = 312;
  return (
    <g>
      <TreeNode x={RX + 95} y={FY} w={300} n={t.feed} />
      {cols.map((x0, i) => {
        const k = i + 1;
        return (
          <g key={k}>
            <line x1={RX + 245} y1={FY + 32} x2={x0 + 77} y2={PY} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
            <TreeNode x={x0} y={PY} w={154} n={t[`p${k}`]} />
            <line x1={x0 + 8} y1={PY + 32} x2={x0 + 8} y2={CY + 16} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
            <line x1={x0 + 8} y1={AY + 16} x2={x0 + 14} y2={AY + 16} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
            <line x1={x0 + 8} y1={CY + 16} x2={x0 + 14} y2={CY + 16} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
            <TreeNode x={x0 + 14} y={AY} w={140} n={t[`a${k}`]} />
            <TreeNode x={x0 + 14} y={CY} w={140} n={t[`c${k}`]} />
          </g>
        );
      })}
      <text x={RX + 4} y={364} className="label" fontSize={12.5} style={{ fill: 'var(--muted)' }}>
        tầng 0: Query · tầng 1: Post × 3 · tầng 2: author, commentCount (mỗi nút = một lời gọi resolver)
      </text>
    </g>
  );
}

const DEEP_ROWS = [
  ['0', 'user(id: 7)', '1'],
  ['1', 'friends', '50'],
  ['2', 'friends', '2.500'],
  ['3', 'friends', '125.000'],
  ['4', 'friends', '6.250.000'],
  ['5', 'friends { name }', '312.500.000'],
];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const G = inputs.style !== 'rest';
  const DL = inputs.loader === true;
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const heads: { lane: Lane; title: string; sub: string; tone: Tone }[] = [
    { lane: 'c', title: 'App di động', sub: 'iOS · mạng 4G', tone: 'app' },
    { lane: 'api', title: 'API server', sub: G ? 'Apollo /graphql' : 'Express REST', tone: 'kernel' },
    { lane: 'db', title: 'Postgres', sub: 'posts, users, …', tone: 'hw' },
  ];
  const chip = (text: string, tone: Tone) => (
    <span
      style={{
        fontFamily: 'var(--mono)',
        fontSize: 12,
        padding: '1px 9px',
        borderRadius: 9,
        border: `1.5px solid var(--c-${tone})`,
        color: tone === 'muted' ? 'var(--muted)' : `var(--c-${tone})`,
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </span>
  );
  const st = s.stats;
  return (
    <Stage label="GraphQL vs REST">
      {heads.map((h) => (
        <g key={h.lane}>
          <Box x={LX[h.lane] - 62} y={14} w={124} h={50} title={h.title} sub={h.sub} tone={h.tone} />
          <line x1={LX[h.lane]} x2={LX[h.lane]} y1={66} y2={440} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
        </g>
      ))}

      {vis.map((m, i) => {
        const y = TOP + i * ROW;
        if (m.from === m.to) {
          return (
            <Mover key={m.id} x={0} y={y}>
              <circle cx={LX[m.from]} cy={8} r={4} className={`tone-${m.tone}`} style={{ fill: 'var(--tone)' }} />
              <text x={LX[m.from] + 10} y={13} className={`label tone-${m.tone} tone-text`} fontSize={13}>
                {m.text}
              </text>
            </Mover>
          );
        }
        const dir = LX[m.to] > LX[m.from] ? 1 : -1;
        return (
          <Mover key={m.id} x={0} y={y}>
            <Wire from={[LX[m.from] + dir * 4, 2]} to={[LX[m.to] - dir * 4, 14]} arrow="end" tone={m.tone} label={m.text} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Panel trên phải: màn hình / query / response */}
      <Html x={RX} y={14} w={RW} h={140}>
        <div className={`minitable tone-${s.req.tone}`} style={{ height: '100%' }}>
          <div className="minitable-title">{s.req.title}</div>
          <div style={{ padding: '3px 8px' }}>
            {s.req.lines.map((l, i) => (
              <div key={i} style={{ ...mono11, minHeight: 15, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                {l.t}
              </div>
            ))}
          </div>
        </div>
      </Html>

      {/* Khu giữa phải: cây resolver / payload REST / truy vấn độc hại */}
      {s.mode === 'none' && (
        <Html x={RX} y={162} w={RW} h={210}>
          <div className="minitable tone-muted" style={{ height: '100%' }}>
            <div className="minitable-title">{G ? 'Cây thực thi (resolver)' : 'Dữ liệu tải về'}</div>
            <div style={{ padding: '8px 10px', color: 'var(--muted)' }}>
              {G ? '(sẽ hiện khi server nhận và validate query)' : '(chưa có request nào)'}
            </div>
          </div>
        </Html>
      )}
      {s.mode === 'tree' && <Tree t={s.tree} />}
      {s.mode === 'payload' && (
        <Html x={RX} y={162} w={RW} h={210}>
          <div className={`minitable tone-${s.pay.length > 1 ? 'danger' : 'kernel'}`}>
            <div className="minitable-title">Dữ liệu tải về (KB ước lượng)</div>
            <table style={{ fontSize: 11 }}>
              <thead>
                <tr>
                  <th>request</th>
                  <th>KB</th>
                  <th>dùng</th>
                  <th>thừa</th>
                </tr>
              </thead>
              <tbody>
                {s.pay.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="minitable-empty">
                      (chưa có request nào)
                    </td>
                  </tr>
                ) : (
                  s.pay.map((p, i) => (
                    <tr key={i} className={s.payHl.includes(i) ? 'is-hl' : undefined}>
                      <td style={{ whiteSpace: 'nowrap', padding: '3px 6px' }}>{p.req}</td>
                      <td style={{ whiteSpace: 'nowrap', padding: '3px 6px' }}>{p.kb}</td>
                      <td style={{ padding: '3px 6px' }}>{p.used}</td>
                      <td style={{ padding: '3px 6px' }}>{p.waste}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Html>
      )}
      {s.mode === 'deep' && (
        <Html x={RX} y={162} w={RW} h={210}>
          <MiniTable
            title="Nếu thực thi Boom (mỗi friends mặc định first = 50)"
            head={['tầng', 'trường', 'số nút ở tầng này']}
            rows={DEEP_ROWS}
            highlight={[4, 5]}
            tone="danger"
          />
        </Html>
      )}

      {/* Panel phụ */}
      <Html x={RX} y={378} w={RW} h={64}>
        {s.aux ? (
          <div className={`minitable tone-${s.aux.tone}`} style={{ height: '100%' }}>
            <div className="minitable-title" style={{ padding: '2px 8px' }}>
              {s.aux.title}
            </div>
            <div style={{ padding: '2px 8px' }}>
              {s.aux.lines.map((l, i) => (
                <div key={i} style={{ ...mono11, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                  {l.t}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="minitable tone-muted" style={{ height: '100%' }}>
            <div className="minitable-title" style={{ padding: '2px 8px' }}>
              {G ? 'DataLoader / validation' : 'Ghi chú'}
            </div>
            <div style={{ padding: '2px 8px', color: 'var(--muted)' }}>(không có gì ở bước này)</div>
          </div>
        )}
      </Html>

      {/* Thanh số liệu */}
      <Html x={14} y={450} w={932} h={80}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ height: '100%', padding: '6px 10px' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {chip(`HTTP request: ${st.http}`, st.http > 1 ? 'danger' : st.http ? 'ok' : 'muted')}
            {chip(`đợt round-trip: ${st.rt}`, st.rt > 1 ? 'danger' : st.rt ? 'ok' : 'muted')}
            {chip(`câu SQL: ${st.sql}`, st.sql > 3 ? 'danger' : st.sql ? 'ok' : 'muted')}
            {chip(`tải về: ${st.kb} KB`, st.kb > 5 ? 'danger' : st.kb ? 'ok' : 'muted')}
            {s.verdict && <span style={{ marginLeft: 'auto', fontWeight: 700, color: `var(--c-${s.verdict.tone})` }}>{s.verdict.text}</span>}
          </div>
          <div style={{ marginTop: 7, color: 'var(--muted)' }}>
            Màn hình Trang chủ (3 bài) · {G ? `GraphQL · DataLoader ${DL ? 'BẬT' : 'TẮT'}` : 'REST · 3 endpoint tài nguyên'} · số liệu KB là
            ước lượng
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao có GraphQL?</h2>
      <p>
        REST gói dữ liệu theo <b>tài nguyên</b>: <code>/posts</code>, <code>/users/:id</code>. Màn hình của app thì gói dữ liệu theo{' '}
        <b>giao diện</b>: một thẻ bài viết cần tiêu đề, tên tác giả, số bình luận, nằm rải ở ba tài nguyên. Hai cách gói lệch nhau sinh ra hai
        bệnh:
      </p>
      <ul>
        <li>
          <b>Over-fetching</b>: endpoint trả mọi trường, màn hình dùng vài trường. Tốn băng thông, và dễ lộ dữ liệu không nên trả.
        </li>
        <li>
          <b>Under-fetching</b>: một endpoint không đủ, client phải gọi thêm, thường nối tiếp (waterfall), mỗi đợt một round-trip.
        </li>
      </ul>
      <p>
        Facebook tạo GraphQL (2012, công bố 2015) cho app di động News Feed: mạng chậm, nhiều phiên bản app, mỗi màn hình cần một tổ hợp dữ
        liệu khác nhau. Ý tưởng: server công bố một <b>schema có kiểu</b>, client gửi câu truy vấn mô tả đúng <b>hình dạng</b> dữ liệu nó cần,
        nhận về đúng hình dạng đó trong một request.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Schema</b> (SDL): type, trường, tham số, <code>!</code> cho không-null. Ba điểm vào: <code>Query</code> (đọc),{' '}
          <code>Mutation</code> (ghi, chạy tuần tự từng trường gốc), <code>Subscription</code> (đẩy sự kiện, thường qua WebSocket).
        </li>
        <li>
          <b>Parse</b> chuỗi query thành AST, <b>validate</b> với schema và các luật tự thêm (độ sâu, chi phí). Sai thì trả lỗi, không chạy gì.
        </li>
        <li>
          <b>Execute</b>: đi từ gốc xuống, mỗi trường gọi một <b>resolver</b> <code>(parent, args, context, info)</code>. Trường không có
          resolver dùng resolver mặc định (<code>parent[fieldName]</code>). Resolver có thể trả Promise; các trường anh em của Query chạy song
          song.
        </li>
        <li>
          <b>Ghép response</b> theo đúng hình dạng query trong <code>data</code>; lỗi từng trường vào <code>errors</code> kèm <code>path</code>.
        </li>
      </ol>
      <pre>
        <code>{`# Thử bằng curl
curl -s http://localhost:4000/graphql -H 'Content-Type: application/json' \\
  -d '{"query":"query HomeFeed { feed(first: 3) { id title author { name } commentCount } }"}' | jq

# Response
{ "data": { "feed": [ { "id": "p1", "title": "Ra mắt v2",
                        "author": { "name": "An" }, "commentCount": 12 }, … ] } }`}</code>
      </pre>

      <h2>REST hay GraphQL: so sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>REST</th>
            <th>GraphQL</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Hình dạng response</td>
            <td>server quyết định theo endpoint</td>
            <td>client quyết định theo câu query</td>
          </tr>
          <tr>
            <td>Màn hình nhiều tài nguyên</td>
            <td>nhiều request, hoặc viết endpoint BFF riêng</td>
            <td>một request</td>
          </tr>
          <tr>
            <td>Cache HTTP / CDN</td>
            <td>có sẵn: GET + URL + Cache-Control, ETag</td>
            <td>khó: POST một URL; cần persisted query qua GET, cache phía client</td>
          </tr>
          <tr>
            <td>N+1</td>
            <td>xảy ra ở client (N+1 request)</td>
            <td>xảy ra ở resolver (N+1 câu SQL), chữa bằng DataLoader</td>
          </tr>
          <tr>
            <td>Chi phí một request</td>
            <td>gần như cố định theo endpoint</td>
            <td>tuỳ câu query: cần depth/cost limit</td>
          </tr>
          <tr>
            <td>Mã lỗi</td>
            <td>HTTP status (404, 409, 422…)</td>
            <td>thường 200 + mảng errors; lỗi một phần</td>
          </tr>
          <tr>
            <td>Tiến hoá API</td>
            <td>versioning (/v2), thêm trường</td>
            <td>thêm trường, <code>@deprecated</code>, theo dõi trường nào còn được dùng</td>
          </tr>
          <tr>
            <td>Upload file, streaming</td>
            <td>tự nhiên (multipart, range)</td>
            <td>không có trong spec, thường dùng REST/presigned URL bên cạnh</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>API public, tài nguyên rõ ràng, cần cache mạnh</td>
            <td>nhiều loại client, màn hình phức tạp, đội frontend lớn</td>
          </tr>
        </tbody>
      </table>

      <h2>N+1 và DataLoader</h2>
      <p>
        Resolver được viết cho <b>một</b> object cha, nên <code>Post.author</code> chạy N lần cho N post, mỗi lần một câu SQL. DataLoader chữa mà
        không bắt bạn bỏ mô hình resolver:
      </p>
      <ul>
        <li>
          <code>loader.load(key)</code> trả Promise và ghi key vào hàng chờ. Mặc định DataLoader hẹn lịch dispatch sau khi các Promise job hiện
          tại chạy xong (dùng <code>process.nextTick</code> trong Node). Mọi <code>load()</code> xảy ra trong cùng tick được gom vào{' '}
          <b>một</b> lần gọi batch function.
        </li>
        <li>
          Batch function nhận mảng key (đã bỏ trùng), trả mảng kết quả <b>cùng độ dài, cùng thứ tự</b>. Phần tử lỗi có thể là một{' '}
          <code>Error</code> riêng.
        </li>
        <li>
          Có cache theo key, nhưng là <b>memoization trong một request</b>, không phải cache dùng chung. Tạo loader mới cho mỗi request trong{' '}
          <code>context</code>.
        </li>
        <li>
          <code>maxBatchSize</code> để chặn câu <code>IN</code>/<code>ANY</code> quá dài; loader cho quan hệ 1-n (comments của post) trả mảng
          con cho mỗi key.
        </li>
      </ul>
      <p>
        Kết quả: số câu SQL tỉ lệ với <b>số tầng</b> của query, không theo số phần tử. Xem thêm bài <a href="#/lesson/n-plus-one">N+1 query</a>{' '}
        và <a href="#/lesson/event-loop">Event loop JavaScript</a> để hiểu "tick".
      </p>

      <h2>Bảo vệ server khỏi truy vấn đắt</h2>
      <ul>
        <li>
          <b>Giới hạn độ sâu</b> (<code>graphql-depth-limit</code>) chặn truy vấn lồng vòng (user → friends → friends…).
        </li>
        <li>
          <b>Phân tích chi phí</b> (<code>graphql-query-complexity</code> hoặc tự viết): mỗi trường có chi phí, trường danh sách nhân với{' '}
          <code>first</code>; vượt trần thì từ chối trước khi chạy.
        </li>
        <li>
          <b>Trần phân trang</b> trong resolver (<code>Math.min(first, 100)</code>), bắt buộc phân trang cursor cho danh sách.
        </li>
        <li>
          <b>Persisted query allowlist</b>: API chỉ cho app của mình thì chỉ chạy query đã đăng ký lúc build.
        </li>
        <li>
          <b>Alias và batching</b>: <code>{'{ a1: login(…) a2: login(…) … a1000: login(…) }'}</code> là 1000 lần thử mật khẩu trong một HTTP
          request. Rate limit theo thao tác/chi phí, không chỉ theo request (bài <a href="#/lesson/rate-limiting">Rate limiting</a>).
        </li>
        <li>Timeout toàn request, và tắt introspection ở production nếu schema không cần công khai (giảm bớt trinh sát, không phải bảo mật thật).</li>
      </ul>
      <pre>
        <code>{`// Apollo Server 4: luật validate + trần chi phí
import depthLimit from "graphql-depth-limit";
import { createComplexityRule, simpleEstimator, fieldExtensionsEstimator } from "graphql-query-complexity";

const server = new ApolloServer({
  typeDefs, resolvers,
  validationRules: [
    depthLimit(5),
    createComplexityRule({
      maximumComplexity: 1000,
      estimators: [fieldExtensionsEstimator(), simpleEstimator({ defaultComplexity: 1 })],
      onComplete: (c) => metrics.histogram("graphql_cost", c),
    }),
  ],
});
// Lưu ý: createComplexityRule cần biết variables của request; tham khảo tài liệu
// thư viện để gắn đúng variables (vd qua plugin didResolveOperation).`}</code>
      </pre>

      <h2>Caching</h2>
      <ul>
        <li>
          <b>HTTP/CDN</b>: dùng persisted query qua <code>GET</code> để URL ổn định, đặt <code>Cache-Control</code> theo gợi ý{' '}
          <code>@cacheControl(maxAge: 30)</code> trên từng trường (response lấy maxAge nhỏ nhất). Dữ liệu riêng tư phải{' '}
          <code>scope: PRIVATE</code>.
        </li>
        <li>
          <b>Client</b>: Apollo Client/Relay chuẩn hoá cache theo <code>__typename:id</code>; luôn hỏi <code>id</code> để cache gộp đúng.
        </li>
        <li>
          <b>Server</b>: cache kết quả resolver đắt trong Redis với key gồm cả quyền của người xem (bài{' '}
          <a href="#/lesson/cache-aside">Cache-aside</a>).
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Không dùng DataLoader: API "nhanh khi test" (3 bản ghi), sập khi trang có 50 phần tử, mỗi phần tử lồng thêm danh sách.</li>
        <li>
          Tạo DataLoader <b>toàn cục</b> thay vì mỗi request: dữ liệu cũ mãi, và tệ hơn là user A thấy object đã cache theo quyền của user B.
        </li>
        <li>Batch function trả mảng sai thứ tự hoặc thiếu phần tử (DB không đảm bảo thứ tự dòng): author bị gán nhầm bài.</li>
        <li>Đặt mọi trường là non-null (<code>!</code>): một lỗi nhỏ ở trường lá làm null cả <code>data</code>.</li>
        <li>Monitoring chỉ đếm HTTP 5xx: GraphQL trả 200 kèm <code>errors</code>, lỗi không bao giờ hiện lên dashboard.</li>
        <li>
          Kiểm quyền ở resolver con một cách rời rạc (quên ở <code>User.email</code>). Đặt phân quyền ở tầng nghiệp vụ dùng chung cho REST và
          GraphQL.
        </li>
        <li>Không giới hạn <code>first</code>/độ sâu/chi phí trên API public.</li>
        <li>Coi GraphQL như "SQL qua HTTP": schema phản chiếu bảng DB thay vì phản chiếu nhu cầu của client.</li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Chọn khi nào</b>: nhiều client (web, iOS, Android, đối tác) với nhu cầu khác nhau, màn hình phức tạp, đội frontend muốn tự chủ thì
          GraphQL đáng tiền. API public đơn giản, cần cache CDN mạnh, hoặc service-to-service nội bộ (nên xem <a href="#/lesson/grpc">gRPC</a>)
          thì REST/gRPC thường gọn hơn.
        </li>
        <li>
          <b>GraphQL là một kiểu BFF</b>: nó thường đứng trước nhiều microservice, resolver gọi service phía sau. Với nhiều đội, Apollo Federation
          ghép các subgraph thành một supergraph (bài <a href="#/lesson/api-gateway">API gateway &amp; BFF</a>). DataLoader vẫn cần, chỉ là gom
          lời gọi HTTP/gRPC thay vì SQL.
        </li>
        <li>
          <b>Observability theo operation</b>: log và metric theo <code>operationName</code> + hash của query, đo thời gian từng resolver
          (tracing), đếm câu SQL mỗi request; HTTP path luôn là <code>/graphql</code> nên metric theo URL vô nghĩa.
        </li>
        <li>
          <b>Tiến hoá schema</b>: không version theo URL; thêm trường mới, đánh <code>@deprecated(reason: …)</code> trường cũ, dùng số liệu sử
          dụng trường (field usage) để biết khi nào xoá an toàn. Thay đổi phá vỡ (đổi nullable sang non-null ở input, xoá trường) phải kiểm
          trong CI bằng công cụ so sánh schema.
        </li>
        <li>
          <b>Phân trang</b>: dùng connection kiểu Relay (<code>edges</code>, <code>pageInfo.endCursor</code>) với cursor ổn định, không dùng
          offset cho danh sách lớn.
        </li>
        <li>
          <b>Mutation</b> vẫn cần idempotency (bài <a href="#/lesson/idempotency-key">Idempotency key</a>): client retry một mutation timeout
          y hệt như POST.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Over-fetching và under-fetching là gì? GraphQL giải quyết thế nào?</b> Over: nhận nhiều trường hơn cần; under: một request không
          đủ, phải gọi thêm. GraphQL cho client chọn trường và lồng quan hệ trong một query.
        </li>
        <li>
          <b>Vì sao GraphQL dễ bị N+1? DataLoader hoạt động thế nào?</b> Resolver chạy độc lập cho từng object cha. DataLoader gom các{' '}
          <code>load(key)</code> trong cùng tick, bỏ trùng, gọi batch function một lần, trả kết quả theo đúng thứ tự key; tạo mới cho mỗi
          request.
        </li>
        <li>
          <b>Vì sao cache HTTP với GraphQL khó? Làm sao khắc phục?</b> Mọi truy vấn là POST tới cùng URL. Dùng persisted query qua GET + CDN,
          cache chuẩn hoá phía client, cache resolver phía server.
        </li>
        <li>
          <b>Làm sao chống truy vấn độc hại?</b> Depth limit, cost analysis theo <code>first</code>, trần phân trang, timeout, rate limit theo
          chi phí, allowlist persisted query.
        </li>
        <li>
          <b>GraphQL trả 200 cho request lỗi thì monitor thế nào?</b> Đếm <code>errors</code> theo operation và <code>extensions.code</code>,
          trace từng resolver, alert theo tỉ lệ lỗi của operation.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Đếm câu SQL mỗi request: bật log trong Postgres (môi trường dev)
ALTER SYSTEM SET log_statement = 'all'; SELECT pg_reload_conf();
tail -f /var/log/postgresql/postgresql-*.log | grep -c "SELECT"

# Hoặc đếm trong app: plugin Apollo gắn bộ đếm vào context
const countSql = { async requestDidStart({ contextValue }) {
  return { async willSendResponse() {
    console.log("operation", contextValue.opName, "sql =", contextValue.db.count);
  } };
} };

# Xem schema (introspection): tên mọi type
curl -s localhost:4000/graphql -H 'Content-Type: application/json' \\
  -d '{"query":"{ __schema { types { name } } }"}' | jq '.data.__schema.types[].name'

# So sánh với REST: đếm request và byte trong DevTools → Network (lọc Fetch/XHR)`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/rest-api-design">Thiết kế REST API</a>, <a href="#/lesson/http-caching">HTTP caching</a>,{' '}
        <a href="#/lesson/n-plus-one">N+1 query</a>, <a href="#/lesson/api-gateway">API gateway &amp; BFF</a>,{' '}
        <a href="#/lesson/grpc">gRPC</a>, <a href="#/lesson/rate-limiting">Rate limiting</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'graphql',
  section: 'api',
  order: 707,
  level: 'Junior',
  title: 'GraphQL vs REST',
  short: 'GraphQL',
  summary: 'Client chọn đúng trường cần lấy, resolver chạy thế nào, vấn đề N+1 với DataLoader và khi nào nên dùng GraphQL.',
  code: [
    { name: 'schema.graphql', lang: 'text', source: SCHEMA, caption: 'Schema, câu query HomeFeed và truy vấn độc hại' },
    { name: 'resolvers', lang: 'go', source: '', variants: RESOLVERS, caption: 'Resolver: N+1 và bản dùng DataLoader, luật validate' },
    { name: 'rest', lang: 'go', source: '', variants: REST, caption: 'Cùng màn hình bằng REST: server' },
    { name: 'client.js', lang: 'text', source: CLIENT_JS, caption: 'Client tự ghép dữ liệu (JavaScript chạy trên app/trình duyệt)' },
  ],
  inputs: [
    {
      key: 'style',
      label: 'Kiểu API',
      type: 'select',
      options: [
        { value: 'graphql', label: 'GraphQL (một request)' },
        { value: 'rest', label: 'REST (endpoint theo tài nguyên)' },
      ],
    },
    { key: 'loader', label: 'DataLoader', type: 'toggle', hint: 'Chỉ áp dụng với GraphQL: gom N câu SQL thành 1' },
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'normal', label: 'Chỉ màn hình Trang chủ' },
        { value: 'deep', label: 'Thêm truy vấn độc hại lồng sâu' },
      ],
    },
  ],
  defaults: { style: 'graphql', loader: false, scenario: 'normal' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request của app' },
    { tone: 'kernel', label: 'API server / câu SQL' },
    { tone: 'dns', label: 'DataLoader: key đang chờ, batch' },
    { tone: 'ok', label: 'Resolver xong, kết quả tốt' },
    { tone: 'danger', label: 'Lặp, thừa, N+1, truy vấn độc hại' },
    { tone: 'net', label: 'Cache HTTP / persisted query' },
    { tone: 'hw', label: 'Postgres' },
  ],
};

export default lesson;
