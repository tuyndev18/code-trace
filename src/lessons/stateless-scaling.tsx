import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Fix = 'none' | 'sticky' | 'shared';
type Hop = 'ul' | 'ls' | 'sr' | 's3';

interface Srv {
  on: boolean;
  up: boolean;
  sess: string[];
  files: string[];
  load: number;
  mark: 'new' | 'hit' | 'fail' | 'down' | null;
  /** Ghi đè dòng 1/2 trong hộp server (state ẩn khác). */
  l1?: string;
  l2?: string;
  why?: string;
}

interface S {
  srv: Srv[];
  lb: { algo: string; tone: Tone; line: string };
  user: { cookies: string[]; status: string; tone: Tone };
  redis: { on: boolean; sess: string[] };
  s3: { on: boolean; files: string[] };
  pkt: { key: string; hop: Hop; srv: number; text: string; tone: Tone } | null;
  hl: string[];
  hist: { text: string; tone: Tone }[];
}

/* ---------------- Code ---------------- */

const APP_V1: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// main.go (bản 1 server): state nằm trong tiến trình
var sessions = map[string]int64{}         // session trong RAM tiến trình «session»
const uploadDir = "/var/app/uploads"      // đĩa của CHÍNH máy này «upload»

func login(w http.ResponseWriter, r *http.Request) {
	user := checkPassword(r)
	sid := rand.Text()
	sessions[sid] = user.ID                                  // ghi vào RAM server này «setsess»
	http.SetCookie(w, &http.Cookie{Name: "sid", Value: sid}) // Set-Cookie: sid=abc «cookie»
}

func me(w http.ResponseWriter, r *http.Request) {
	c, err := r.Cookie("sid")
	if err != nil || sessions[c.Value] == 0 { «check401»
		w.WriteHeader(401); return                           // không thấy sid=abc
	}
	json.NewEncoder(w).Encode(getUser(sessions[c.Value])) «getuser»
}

func avatar(w http.ResponseWriter, r *http.Request) { «avatar»
	f, hdr, _ := r.FormFile("file")
	dst, _ := os.Create(filepath.Join(uploadDir, hdr.Filename)) // file nằm ở /var/app/uploads
	io.Copy(dst, f)
	json.NewEncoder(w).Encode(map[string]string{"url": "/uploads/" + hdr.Filename}) «avurl»
}

func main() {
	http.HandleFunc("POST /login", login)
	http.HandleFunc("GET /me", me)
	http.HandleFunc("POST /avatar", avatar)
	http.Handle("/uploads/", http.StripPrefix("/uploads", http.FileServer(http.Dir(uploadDir)))) «static»
	http.ListenAndServe(":3000", nil)
}
`,
  },
  node: {
    file: 'app.ts',
    source: `// app.ts (bản 1 server): state nằm trong tiến trình
import express from "express";
import session from "express-session";
import multer from "multer";
const app = express();

app.use(session({ secret: SECRET }));               // mặc định: MemoryStore = RAM «session»
const upload = multer({ dest: "/var/app/uploads" }); // đĩa của CHÍNH máy này «upload»

app.post("/login", async (req, res) => {
  const user = await checkPassword(req.body);
  req.session.userId = user.id;                     // ghi vào RAM server này «setsess»
  res.json({ ok: true });                           // Set-Cookie: sid=abc «cookie»
});

app.get("/me", async (req, res) => {
  if (!req.session.userId) return res.status(401).end(); // không thấy sid=abc «check401»
  res.json(await getUser(req.session.userId)); «getuser»
});

app.post("/avatar", upload.single("file"), (req, res) => { «avatar»
  res.json({ url: "/uploads/" + req.file!.filename });   // file nằm ở /var/app/uploads «avurl»
});
app.use("/uploads", express.static("/var/app/uploads")); «static»
`,
  },
  java: {
    file: 'AccountController.java',
    source: `// AccountController.java (bản 1 server): state nằm trong tiến trình
// HttpSession mặc định của Tomcat nhúng: Map trong RAM của JVM này «session»
@RestController
class AccountController {
  static final Path UPLOADS = Path.of("/var/app/uploads"); // đĩa của CHÍNH máy này «upload»

  @PostMapping("/login")
  Map<String, Boolean> login(@RequestBody Credentials body, HttpSession session) {
    User user = auth.checkPassword(body);
    session.setAttribute("userId", user.id());  // ghi vào RAM server này «setsess»
    return Map.of("ok", true);                   // Set-Cookie: JSESSIONID=abc «cookie»
  }

  @GetMapping("/me")
  ResponseEntity<User> me(HttpSession session) {
    Long uid = (Long) session.getAttribute("userId");
    if (uid == null) return ResponseEntity.status(401).build(); // không thấy sid=abc «check401»
    return ResponseEntity.ok(users.findById(uid)); «getuser»
  }

  @PostMapping("/avatar") «avatar»
  Map<String, String> avatar(@RequestParam MultipartFile file) throws IOException {
    file.transferTo(UPLOADS.resolve(file.getOriginalFilename())); // file nằm ở /var/app/uploads
    return Map.of("url", "/uploads/" + file.getOriginalFilename()); «avurl»
  }
}
// application.yml: spring.mvc.static-path-pattern=/uploads/**
//                  spring.web.resources.static-locations=file:/var/app/uploads/ «static»
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs (bản 1 server): state nằm trong tiến trình
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddDistributedMemoryCache();     // session lưu trong RAM tiến trình «session»
builder.Services.AddSession();
var app = builder.Build();
app.UseSession();
const string Uploads = "/var/app/uploads";        // đĩa của CHÍNH máy này «upload»

app.MapPost("/login", async (Credentials body, HttpContext ctx) =>
{
    var user = await CheckPassword(body);
    ctx.Session.SetInt32("userId", user.Id);      // ghi vào RAM server này «setsess»
    return Results.Json(new { ok = true });       // Set-Cookie: .AspNetCore.Session=abc «cookie»
});

app.MapGet("/me", async (HttpContext ctx) =>
{
    if (ctx.Session.GetInt32("userId") is not int uid) return Results.StatusCode(401); // không thấy sid=abc «check401»
    return Results.Json(await GetUser(uid)); «getuser»
});

app.MapPost("/avatar", async (IFormFile file) => «avatar»
{
    await using var dst = File.Create(Path.Combine(Uploads, file.FileName)); // file nằm ở /var/app/uploads
    await file.CopyToAsync(dst);
    return Results.Json(new { url = $"/uploads/{file.FileName}" }); «avurl»
});
app.UseStaticFiles(new StaticFileOptions {
    FileProvider = new PhysicalFileProvider(Uploads), RequestPath = "/uploads" }); «static»
app.Run();
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs (bản 1 server): state nằm trong tiến trình (axum + tower-sessions)
const UPLOADS: &str = "/var/app/uploads";                // đĩa của CHÍNH máy này «upload»

async fn login(session: Session, Json(body): Json<Credentials>) -> Json<Value> {
    let user = check_password(&body).await;
    session.insert("user_id", user.id).await.unwrap();   // ghi vào RAM server này «setsess»
    Json(json!({ "ok": true }))                          // Set-Cookie: id=abc «cookie»
}

async fn me(session: Session) -> Result<Json<User>, StatusCode> {
    let Some(uid) = session.get::<i64>("user_id").await.unwrap() else {
        return Err(StatusCode::UNAUTHORIZED);            // không thấy sid=abc «check401»
    };
    Ok(Json(get_user(uid).await)) «getuser»
}

async fn avatar(mut form: Multipart) -> Json<Value> { «avatar»
    let field = form.next_field().await.unwrap().unwrap();
    let name = field.file_name().unwrap().to_string();
    tokio::fs::write(format!("{UPLOADS}/{name}"), field.bytes().await.unwrap()).await.unwrap();
    Json(json!({ "url": format!("/uploads/{name}") }))  // file nằm ở /var/app/uploads «avurl»
}

#[tokio::main]
async fn main() {
    let sessions = SessionManagerLayer::new(MemoryStore::default()); // session trong RAM «session»
    let app = Router::new()
        .route("/login", post(login)).route("/me", get(me)).route("/avatar", post(avatar))
        .nest_service("/uploads", ServeDir::new(UPLOADS)) «static»
        .layer(sessions);
    axum::serve(tokio::net::TcpListener::bind("0.0.0.0:3000").await.unwrap(), app).await.unwrap();
}
`,
  },
};

const APP_V2: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// main.go (stateless): đưa state ra ngoài tiến trình (scs + redis, aws-sdk-go-v2)
var sessions = scs.New()
var s3c = s3.NewFromConfig(awsCfg) // region ap-southeast-1

func init() {
	pool := &redis.Pool{Dial: func() (redis.Conn, error) { return redis.Dial("tcp", "sessions.internal:6379") }} «redis»
	sessions.Store = redisstore.NewWithPrefix(pool, "sess:") // mọi server đọc chung «store»
	sessions.Lifetime = 7 * 24 * time.Hour
	sessions.Cookie.HttpOnly, sessions.Cookie.Secure = true, true
}

func avatar(w http.ResponseWriter, r *http.Request) { «avatar»
	f, _, _ := r.FormFile("file") // tối đa 5 MB (http.MaxBytesReader)
	key := fmt.Sprintf("avatars/%d/%s.jpg", sessions.GetInt64(r.Context(), "userId"), uuid.NewString()) «key»
	_, err := s3c.PutObject(r.Context(), &s3.PutObjectInput{ «put»
		Bucket: aws.String("shop-uploads"), Key: aws.String(key), Body: f})
	if err != nil { http.Error(w, err.Error(), 502); return }
	json.NewEncoder(w).Encode(map[string]string{"url": "https://cdn.shop.vn/" + key}) // không thuộc server nào «url»
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /avatar", avatar)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) }) // cho LB / autoscaler «healthz»
	http.ListenAndServe(":3000", sessions.LoadAndSave(mux))
}
`,
  },
  node: {
    file: 'app.ts',
    source: `// app.ts (stateless): đưa state ra ngoài tiến trình
import { createClient } from "redis";
import { RedisStore } from "connect-redis";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

const redis = createClient({ url: "redis://sessions.internal:6379" }); «redis»
await redis.connect();
app.use(session({
  store: new RedisStore({ client: redis, prefix: "sess:" }), // mọi server đọc chung «store»
  secret: SECRET,
  cookie: { httpOnly: true, secure: true, maxAge: 7 * 86400e3 },
}));

const s3 = new S3Client({ region: "ap-southeast-1" });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5e6 } });

app.post("/avatar", upload.single("file"), async (req, res) => { «avatar»
  const key = "avatars/" + req.session.userId + "/" + crypto.randomUUID() + ".jpg"; «key»
  await s3.send(new PutObjectCommand({ Bucket: "shop-uploads", Key: key, Body: req.file!.buffer })); «put»
  res.json({ url: "https://cdn.shop.vn/" + key });      // không thuộc server nào «url»
});

app.get("/healthz", (req, res) => res.send("ok"));       // cho LB / autoscaler «healthz»
`,
  },
  java: {
    file: 'AvatarController.java',
    source: `// AvatarController.java (stateless): Spring Session Data Redis + AWS SDK v2
// application.yml: spring.data.redis.host=sessions.internal, port 6379 «redis»
@Configuration
@EnableRedisHttpSession(redisNamespace = "sess", maxInactiveIntervalInSeconds = 604800)
class SessionConfig {} // HttpSession nằm ở Redis: mọi server đọc chung «store»

@RestController
class AvatarController {
  private final S3Client s3 = S3Client.builder().region(Region.AP_SOUTHEAST_1).build();

  @PostMapping("/avatar") «avatar»
  Map<String, String> avatar(@RequestParam MultipartFile file, HttpSession session) throws IOException {
    String key = "avatars/" + session.getAttribute("userId") + "/" + UUID.randomUUID() + ".jpg"; «key»
    s3.putObject(b -> b.bucket("shop-uploads").key(key), RequestBody.fromBytes(file.getBytes())); «put»
    return Map.of("url", "https://cdn.shop.vn/" + key);   // không thuộc server nào «url»
  }

  @GetMapping("/healthz")
  String healthz() { return "ok"; }                       // cho LB / autoscaler «healthz»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs (stateless): đưa state ra ngoài tiến trình
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddStackExchangeRedisCache(o => {
    o.Configuration = "sessions.internal:6379"; o.InstanceName = "sess:"; }); «redis»
builder.Services.AddSession(o => {                         // session ở Redis, mọi server đọc chung «store»
    o.IdleTimeout = TimeSpan.FromDays(7);
    o.Cookie.HttpOnly = true; o.Cookie.SecurePolicy = CookieSecurePolicy.Always; });
builder.Services.AddSingleton<IAmazonS3>(new AmazonS3Client(RegionEndpoint.APSoutheast1));
var app = builder.Build();
app.UseSession();

app.MapPost("/avatar", async (IFormFile file, HttpContext ctx, IAmazonS3 s3) => «avatar»
{
    var key = $"avatars/{ctx.Session.GetInt32("userId")}/{Guid.NewGuid()}.jpg"; «key»
    await s3.PutObjectAsync(new PutObjectRequest { «put»
        BucketName = "shop-uploads", Key = key, InputStream = file.OpenReadStream() });
    return Results.Json(new { url = $"https://cdn.shop.vn/{key}" }); // không thuộc server nào «url»
}).DisableAntiforgery();

app.MapGet("/healthz", () => "ok");                        // cho LB / autoscaler «healthz»
app.Run();
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs (stateless): axum + tower-sessions-redis-store + aws-sdk-s3
async fn avatar(session: Session, State(s3): State<S3>, mut form: Multipart) -> Json<Value> { «avatar»
    let uid: i64 = session.get("user_id").await.unwrap().unwrap_or_default();
    let key = format!("avatars/{uid}/{}.jpg", Uuid::new_v4()); «key»
    let bytes = form.next_field().await.unwrap().unwrap().bytes().await.unwrap();
    s3.put_object().bucket("shop-uploads").key(&key).body(bytes.into()).send().await.unwrap(); «put»
    Json(json!({ "url": format!("https://cdn.shop.vn/{key}") }))  // không thuộc server nào «url»
}

#[tokio::main]
async fn main() {
    let pool = Pool::new(Config::from_url("redis://sessions.internal:6379").unwrap(), None, None, None, 6).unwrap(); «redis»
    pool.init().await.unwrap();
    let sessions = SessionManagerLayer::new(RedisStore::new(pool))  // mọi server đọc chung «store»
        .with_secure(true).with_expiry(Expiry::OnInactivity(Duration::days(7)));
    let s3 = S3::new(&aws_config::from_env().region("ap-southeast-1").load().await);
    let app = Router::new()
        .route("/avatar", post(avatar))
        .route("/healthz", get(|| async { "ok" }))                 // cho LB / autoscaler «healthz»
        .with_state(s3).layer(sessions);
    axum::serve(tokio::net::TcpListener::bind("0.0.0.0:3000").await.unwrap(), app).await.unwrap();
}
`,
  },
};

const HAPROXY = `# haproxy.cfg: load balancer trước các server API
frontend https
    bind :443 ssl crt /etc/ssl/shop.pem
    default_backend api

backend api
    balance roundrobin
    cookie SERVERID insert indirect nocache   # chỉ bật khi dùng sticky session
    option httpchk GET /healthz
    server s1 10.0.1.11:3000 check cookie s1
    server s2 10.0.1.12:3000 check cookie s2
    server s3 10.0.1.13:3000 check cookie s3  # autoscaler thêm
    server s4 10.0.1.14:3000 check cookie s4  # autoscaler thêm
`;

function ref(file: string, src: string, ...frags: string[]) {
  const lines = src.split('\n');
  const nums = frags.map((raw) => {
    const m = /^([\s\S]*)@(\d+)$/.exec(raw);
    const f = m ? m[1] : raw;
    let n = m ? Number(m[2]) : 1;
    const i = lines.findIndex((l) => l.includes(f) && --n === 0);
    if (i < 0) throw new Error(`${file}: không thấy "${raw}"`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
const v1 = (...anchors: string[]) => `app-v1:${anchors.map((a) => '@' + a).join(',')}`;
const v2 = (...anchors: string[]) => `app-stateless:${anchors.map((a) => '@' + a).join(',')}`;
const hp = (...f: string[]) => ref('haproxy.cfg', HAPROXY, ...f);

/* ---------------- Mô phỏng ---------------- */

const blank = (): Srv => ({ on: false, up: true, sess: [], files: [], load: 0, mark: null });

function build(inputs: Record<string, unknown>) {
  const fv = String(inputs.fix ?? 'none');
  const fix: Fix = fv === 'sticky' || fv === 'shared' ? fv : 'none';

  const r = recorder<S>({
    srv: [{ ...blank(), on: true, load: 35 }, blank(), blank(), blank()],
    lb: { algo: '1 server', tone: 'muted', line: '' },
    user: { cookies: [], status: 'chưa đăng nhập', tone: 'muted' },
    redis: { on: false, sess: [] },
    s3: { on: false, files: [] },
    pkt: null,
    hl: [],
    hist: [],
  });
  const s = r.state;
  const clr = () =>
    s.srv.forEach((x) => {
      x.mark = x.up ? null : 'down';
      x.l1 = undefined;
      x.l2 = undefined;
    });
  const push = (text: string, tone: Tone) => {
    s.hist = [...s.hist, { text, tone }].slice(-5);
  };
  const go = (hop: Hop, srv: number, text: string, tone: Tone, key: string) => {
    s.pkt = { key, hop, srv, text, tone };
  };

  /* ---------- 1. Một server ---------- */
  r.step(
    {
      title: 'Một server: mọi thứ nằm trong một tiến trình',
      note: (
        <>
          <p>
            Ứng dụng chạy trên đúng một máy <b>server-1</b>. Code dùng session mặc định của framework (lưu trong{' '}
            <b>RAM của tiến trình</b>) và ghi file upload xuống <b>đĩa của máy</b>. Với một server, mọi thứ chạy hoàn hảo.
          </p>
          <p>
            Đây là server <b>stateful</b>: nó giữ dữ liệu mà request sau cần tới. Bài này cho thấy vì sao điều đó cản trở việc thêm server.
          </p>
        </>
      ),
      code: v1('session', 'upload'),
      log: log.os('server-1 10.0.1.11:3000 · sessions: MemoryStore · uploads: /var/app/uploads'),
    },
    () => {
      s.hl = ['s0'];
    },
  );

  r.step(
    {
      title: 'An đăng nhập: session nằm trong RAM của server-1',
      note: (
        <p>
          An gửi <code>POST /login</code>. Server-1 tạo session id <code>abc</code>, lưu <code>abc → userId An</code> trong một <code>Map</code> trong
          RAM, rồi trả cookie <code>sid=abc</code>. Từ giờ trình duyệt gửi kèm cookie này ở mọi request. Cookie chỉ là "số vé"; thông tin thật nằm ở
          server-1.
        </p>
      ),
      code: v1('setsess', 'cookie'),
      log: [log.net('POST /login → server-1'), log.app('server-1: session abc = {userId: An} (RAM)'), log.net('Set-Cookie: sid=abc')],
    },
    () => {
      s.srv[0].sess = ['abc→An'];
      s.srv[0].mark = 'new';
      s.user = { cookies: ['sid=abc'], status: 'đã đăng nhập', tone: 'ok' };
      go('ls', 0, 'POST /login', 'app', 'login');
      s.hl = ['user', 's0'];
      push('POST /login → s1 → 200', 'ok');
    },
  );

  r.step(
    {
      title: 'An tải ảnh đại diện: file nằm trên đĩa server-1',
      note: (
        <p>
          An upload <code>avatar.jpg</code>. Multer ghi xuống <code>/var/app/uploads</code> trên đĩa của server-1 và trả URL{' '}
          <code>/uploads/avatar.jpg</code>. Ảnh hiển thị được vì chính server-1 phục vụ thư mục đó.
        </p>
      ),
      code: v1('avatar', 'avurl', 'static'),
      log: [log.net('POST /avatar → server-1'), log.os('server-1: write /var/app/uploads/avatar.jpg (240 KB)')],
    },
    () => {
      clr();
      s.srv[0].files = ['avatar.jpg'];
      s.srv[0].mark = 'new';
      go('ls', 0, 'POST /avatar', 'app', 'up1');
      push('POST /avatar → s1 → 200', 'ok');
    },
  );

  /* ---------- 2. Thêm server-2 ---------- */
  r.step(
    {
      title: 'Traffic tăng: thêm server-2 phía sau load balancer',
      note: (
        <>
          <p>
            Server-1 chạy 85% CPU giờ cao điểm. Cách nhanh nhất là <b>scale ngang</b>: thêm server-2 chạy cùng code, đặt HAProxy phía trước, chia
            request <b>round-robin</b> (lần lượt s1, s2, s1, s2…).
          </p>
          <p>Mỗi server giờ chỉ gánh một nửa. Nghe hoàn hảo. Nhưng server-2 có RAM riêng và đĩa riêng: nó chưa từng nghe tới session abc.</p>
        </>
      ),
      code: hp('balance roundrobin', 'server s1', 'server s2'),
      log: [log.os('server-2 10.0.1.12:3000 up'), log.net('haproxy: backend api = [s1, s2] · roundrobin')],
    },
    () => {
      clr();
      s.srv[1] = { ...blank(), on: true, load: 45, mark: 'new' };
      s.srv[0].load = 45;
      s.lb = { algo: 'round-robin', tone: 'net', line: 's1, s2, s1, s2…' };
      s.pkt = null;
      s.hl = ['lb', 's1'];
    },
  );

  r.step(
    {
      title: 'Trang sản phẩm (không cần state): chạy tốt trên cả hai',
      note: (
        <p>
          <code>GET /products/42</code> chỉ đọc database, không đụng session hay đĩa local. Request rơi vào server-1 hay server-2 đều cho cùng kết quả.
          Những endpoint như vậy là <b>stateless</b>: thêm bao nhiêu server cũng được. Vấn đề chỉ lộ ra ở các endpoint dựa vào thứ nằm{' '}
          <b>bên trong</b> một server.
        </p>
      ),
      log: [log.net('GET /products/42 → server-1 → 200'), log.net('GET /products/42 → server-2 → 200')],
    },
    () => {
      clr();
      s.srv[1].mark = 'hit';
      s.srv[0].mark = 'hit';
      go('ls', 1, 'GET /products/42', 'ok', 'prod');
      s.hl = ['lb', 's0', 's1'];
      push('GET /products/42 → s1 → 200 ✓', 'ok');
      push('GET /products/42 → s2 → 200 ✓', 'ok');
    },
  );

  r.step(
    {
      title: 'GET /me → LB chọn server-2 → 401: An bị đăng xuất',
      note: (
        <>
          <p>
            An mở trang cá nhân. Trình duyệt vẫn gửi <code>sid=abc</code>, nhưng lần này LB chọn <b>server-2</b>. Server-2 tra kho session trong RAM của nó:
            không có <code>abc</code>. <code>userId</code> trong session rỗng → <b>401</b>. Với An: "tự nhiên bị văng ra trang đăng nhập".
          </p>
        </>
      ),
      code: v1('check401'),
      log: [log.net('GET /me (sid=abc) → haproxy → server-2'), log.warn('server-2: session abc không tồn tại → 401')],
    },
    () => {
      clr();
      s.srv[1].mark = 'fail';
      s.user.status = '401: bị đăng xuất?!';
      s.user.tone = 'danger';
      go('ls', 1, 'GET /me · sid=abc', 'danger', 'me1');
      s.hl = ['user', 'lb', 's1'];
      push('GET /me → s2 → 401 ✗', 'danger');
    },
  );

  r.step(
    {
      title: 'Ảnh đại diện → server-2 → 404',
      note: (
        <p>
          Trang tải <code>/uploads/avatar.jpg</code>. LB chọn server-2, nơi không có file đó trên đĩa: <b>404</b>, ảnh vỡ. Dữ liệu người dùng tải lên giờ
          chỉ tồn tại trên một máy, và nếu máy đó hỏng ổ cứng thì mất luôn.
        </p>
      ),
      code: v1('static'),
      log: log.warn('GET /uploads/avatar.jpg → server-2 → 404'),
    },
    () => {
      clr();
      s.srv[1].mark = 'fail';
      go('ls', 1, 'GET /uploads/avatar', 'danger', 'img1');
      push('GET /uploads/avatar → s2 → 404 ✗', 'danger');
    },
  );

  r.step(
    {
      title: 'F5 lại → server-1 → 200: lỗi lúc có lúc không',
      note: (
        <>
          <p>
            An tải lại trang, round-robin chọn server-1: mọi thứ lại bình thường. Đây là loại bug khó chịu nhất: <b>chập chờn</b>, không tái hiện được
            trên máy dev (chỉ có 1 tiến trình), test đơn vị đều xanh.
          </p>
          <p>
            Không chỉ session và file: mọi thứ để trong RAM/đĩa local đều bị chia mảnh: cache trong process, bộ đếm rate limit, job cron (chạy trùng
            trên mọi server), kết nối WebSocket.
          </p>
        </>
      ),
      code: v1('getuser'),
      log: log.ok('GET /me → server-1 → 200 (may mắn)'),
    },
    () => {
      clr();
      s.srv[0].mark = 'hit';
      s.user.status = 'lại đăng nhập?!';
      s.user.tone = 'kernel';
      go('ls', 0, 'GET /me · sid=abc', 'ok', 'me2');
      s.hl = ['user', 'lb', 's0'];
      push('GET /me → s1 → 200 ✓', 'ok');
    },
  );

  /* ---------- 3. Các nhánh ---------- */
  if (fix === 'none') {
    r.step(
      {
        title: 'Deploy bản mới: restart xoá sạch session',
        note: (
          <p>
            Không sửa gì và deploy bản mới: tiến trình khởi động lại, Map trong RAM biến mất, <b>mọi người dùng</b> bị đăng xuất cùng lúc. Kho session
            trong RAM (MemoryStore của express-session còn in cảnh báo khi chạy) không dành cho production: không chia sẻ được giữa các tiến trình.
          </p>
        ),
        code: v1('session'),
        log: [log.os('deploy: restart server-1, server-2'), log.warn('sessions: 0 (mất toàn bộ) → mọi user bị đăng xuất')],
      },
      () => {
        clr();
        s.srv[0].sess = [];
        s.srv[0].mark = 'down';
        s.srv[1].mark = 'down';
        s.user.status = 'bị đăng xuất';
        s.user.tone = 'danger';
        s.pkt = null;
        s.hl = ['s0', 's1'];
        push('deploy → mọi session mất ✗', 'danger');
      },
    );
    r.step(
      {
        title: 'State ẩn #1: cache trong process lệch nhau',
        note: (
          <p>
            Code có một <code>Map</code> cache giá sản phẩm trong RAM cho nhanh. Admin đổi giá qua server-2: server-2 xoá cache của <b>nó</b>, nhưng
            server-1 vẫn giữ 100k. Người dùng F5 thấy giá nhảy qua lại 100k ↔ 120k tuỳ LB chọn máy nào.
          </p>
        ),
        log: [log.app('admin: PUT /products/42 price=120k → server-2 (xoá cache local)'), log.warn('GET /products/42 → server-1 → 100k (cache cũ)')],
      },
      () => {
        clr();
        s.srv[0].l1 = 'RAM cache: giá #42 = 100k';
        s.srv[1].l1 = 'RAM cache: giá #42 = 120k';
        s.srv[0].mark = 'fail';
        go('ls', 0, 'GET /products/42', 'danger', 'c1');
        s.hl = ['s0', 's1'];
        push('GET /products/42 → s1 → 100k ✗', 'danger');
        push('GET /products/42 → s2 → 120k', 'ok');
      },
    );
    r.step(
      {
        title: 'State ẩn #2: rate limit đếm trong RAM bị nhân đôi',
        note: (
          <p>
            Giới hạn đăng nhập 100 lần/phút mỗi IP, đếm bằng biến trong RAM. Mỗi server đếm riêng, nên bot dò mật khẩu thực tế được <b>200</b> lần/phút
            với 2 server, 400 lần với 4 server. Giới hạn bảo mật lặng lẽ yếu đi mỗi lần scale. Bộ đếm phải nằm ở nơi chung (Redis <code>INCR</code> +{' '}
            <code>EXPIRE</code>), xem <a href="#/lesson/rate-limiting">Rate limiting</a>.
          </p>
        ),
        log: [log.warn('bot 1.2.3.4: server-1 đếm 100/100 · server-2 đếm 100/100'), log.warn('→ 200 lần thử mật khẩu/phút lọt qua')],
      },
      () => {
        clr();
        s.srv[0].l2 = 'ratelimit 1.2.3.4: 100/100';
        s.srv[1].l2 = 'ratelimit 1.2.3.4: 100/100';
        s.srv[0].mark = 'fail';
        s.srv[1].mark = 'fail';
        s.pkt = null;
        push('bot: 200 POST /login lọt (giới hạn 100) ✗', 'danger');
      },
    );
    r.step(
      {
        title: 'State ẩn #3: cron trong app chạy trên mọi server',
        note: (
          <p>
            <code>setInterval</code> / <code>node-cron</code> gửi email báo cáo lúc 8 giờ sáng. Với 2 server, khách nhận <b>2 email</b>; với 4 server, 4
            email. Việc định kỳ nên chạy ở một worker riêng (một replica), hoặc giành lock trước khi chạy.
          </p>
        ),
        log: [log.app('server-1 08:00 cron: sendDailyReport()'), log.app('server-2 08:00 cron: sendDailyReport()'), log.warn('khách nhận 2 email giống nhau')],
      },
      () => {
        clr();
        s.srv[0].l1 = 'cron 08:00: gửi email ✓';
        s.srv[1].l1 = 'cron 08:00: gửi email ✓';
        s.srv[0].mark = 'fail';
        s.srv[1].mark = 'fail';
        push('cron: email báo cáo gửi 2 lần ✗', 'danger');
      },
    );
    r.step(
      {
        title: 'Autoscale 2 → 4 server: càng nhiều server, càng nhiều lỗi',
        note: (
          <p>
            Tải tăng, autoscaler thêm server-3 và server-4. Giả sử An đăng nhập lại ở server-1. Giờ chỉ <b>1/4</b> request của An rơi đúng server có
            session: 75% request bị 401, 75% ảnh bị 404. Thêm server lẽ ra giúp hệ thống khoẻ hơn, nhưng với server stateful nó làm mọi thứ tệ đi.
          </p>
        ),
        code: hp('server s3', 'server s4'),
        log: [log.os('autoscaler: +server-3, +server-4'), log.warn('P(trúng server có session) = 1/4 → 75% request lỗi')],
      },
      () => {
        clr();
        s.srv[0].sess = ['abc→An'];
        s.srv[2] = { ...blank(), on: true, load: 25, mark: 'new' };
        s.srv[3] = { ...blank(), on: true, load: 25, mark: 'new' };
        s.srv[0].load = 25;
        s.srv[1].load = 25;
        s.lb.line = 's1→s2→s3→s4→…';
        s.user.status = '75% request lỗi';
        go('ls', 2, 'GET /me · sid=abc', 'danger', 'me3');
        s.hl = ['lb', 's2', 's3'];
        push('GET /me → s3 → 401 ✗', 'danger');
        push('GET /me → s4 → 401 ✗', 'danger');
      },
    );
    r.step(
      {
        title: 'server-1 hỏng ổ cứng, thay máy mới: ảnh mất vĩnh viễn',
        note: (
          <p>
            Máy ảo của server-1 bị thay (hỏng phần cứng, hoặc autoscaler scale xuống rồi lên lại). Image mới không có thư mục uploads cũ: ảnh đại diện
            của An và mọi người dùng ở server-1 <b>mất vĩnh viễn</b>. Với container, đĩa còn tạm bợ hơn: container bị thay là đĩa của nó biến mất.
          </p>
        ),
        log: [log.warn('server-1: instance replaced · /var/app/uploads trống'), log.warn('GET /uploads/avatar.jpg → 404 ở mọi server')],
      },
      () => {
        clr();
        s.srv[0].files = [];
        s.srv[0].sess = [];
        s.srv[0].l2 = 'đĩa uploads: — (máy mới)';
        s.srv[0].mark = 'fail';
        s.user.status = 'ảnh đại diện mất';
        go('ls', 0, 'GET /uploads/avatar', 'danger', 'lost');
        s.hl = ['s0'];
        push('GET /uploads/avatar → s1 → 404 ✗', 'danger');
      },
    );
    r.step(
      {
        title: 'Tổng kết: server stateful không scale ngang được',
        note: (
          <>
            <p>
              Load balancer chỉ có ích khi <b>server nào cũng trả lời được mọi request</b>. Session trong RAM và file trên đĩa local phá vỡ điều đó.
            </p>
            <p>
              Thử Inputs → <b>Sticky session</b> (cách vá nhanh và các tác dụng phụ) và <b>Session ra Redis + file ra S3</b> (cách làm đúng).
            </p>
          </>
        ),
        log: log.warn('stateful + LB = lỗi chập chờn'),
      },
      () => {
        clr();
        s.pkt = null;
        s.hl = [];
      },
    );
  } else if (fix === 'sticky') {
    r.step(
      {
        title: 'Vá nhanh: sticky session, LB nhớ An thuộc server nào',
        note: (
          <>
            <p>
              Bật <code>cookie SERVERID insert</code> ở HAProxy. Lần đầu LB chọn server theo round-robin và gắn thêm cookie <code>SERVERID=s1</code>.
              Các request sau có cookie đó luôn được gửi về server-1. (Cách khác: <code>balance source</code> băm theo IP.)
            </p>
            <p>Không sửa một dòng code ứng dụng nào. An không còn bị đăng xuất.</p>
          </>
        ),
        code: hp('cookie SERVERID insert', 'server s1'),
        log: [log.net('haproxy: Set-Cookie SERVERID=s1'), log.ok('GET /me (SERVERID=s1) → server-1 → 200')],
      },
      () => {
        clr();
        s.lb = { algo: 'sticky cookie', tone: 'kernel', line: 'SERVERID=s1 → s1' };
        s.user = { cookies: ['sid=abc', 'SERVERID=s1'], status: 'ổn định', tone: 'ok' };
        s.srv[0].mark = 'hit';
        go('ls', 0, 'GET /me · SERVERID=s1', 'ok', 'st1');
        s.hl = ['user', 'lb', 's0'];
        push('GET /me → s1 (sticky) → 200 ✓', 'ok');
      },
    );
    r.step(
      {
        title: 'Nhưng: ảnh của Bình nằm ở server-2, An bị dính ở server-1',
        note: (
          <p>
            Bình (bị dính vào server-2) đăng ảnh sản phẩm. An mở bài của Bình: request ảnh của An luôn đi tới <b>server-1</b> → 404. Sticky chỉ giữ{' '}
            <b>mỗi người</b> ở một server; dữ liệu <b>dùng chung</b> giữa nhiều người vẫn bị chia mảnh. File upload phải nằm ở nơi chung.
          </p>
        ),
        code: v1('static'),
        log: [log.os('server-2: write /var/app/uploads/binh-shoe.jpg'), log.warn('An: GET /uploads/binh-shoe.jpg → server-1 → 404')],
      },
      () => {
        clr();
        s.srv[1].files = ['binh-shoe.jpg'];
        s.srv[1].sess = ['xyz→Bình'];
        s.srv[0].mark = 'fail';
        s.user.status = 'ảnh của Bình 404';
        s.user.tone = 'danger';
        go('ls', 0, 'GET binh-shoe.jpg', 'danger', 'st2');
        push('GET /uploads/binh-shoe → s1 → 404 ✗', 'danger');
      },
    );
    r.step(
      {
        title: 'Vá tiếp bằng ổ mạng chung (NFS) hoặc rsync?',
        note: (
          <>
            <p>
              Cách vá hay gặp: mount cùng một thư mục NFS vào mọi server, hoặc cron <code>rsync</code> uploads giữa các máy. Cả hai "chạy được" nhưng:
              NFS thành <b>điểm chết chung</b> và nút cổ chai I/O, khoá file qua mạng dễ lỗi; rsync có <b>độ trễ</b> (ảnh vừa upload vẫn 404 vài phút)
              và xung đột khi hai máy ghi cùng tên.
            </p>
            <p>Object storage (S3) được thiết kế đúng cho việc này: nhân bản sẵn, truy cập qua HTTP, rẻ, phục vụ thẳng qua CDN.</p>
          </>
        ),
        log: log.warn('NFS: điểm chết chung · rsync: trễ + xung đột'),
      },
      () => {
        clr();
        s.srv[0].l2 = 'đĩa: /mnt/nfs/uploads ?';
        s.srv[1].l2 = 'đĩa: /mnt/nfs/uploads ?';
        s.pkt = null;
        s.hl = ['s0', 's1'];
      },
    );
    r.step(
      {
        title: 'Tải lệch: một server gánh phần lớn',
        note: (
          <p>
            Sticky gắn người dùng với server suốt phiên, nên tải phụ thuộc vào <b>ai</b> đang ở đâu, không còn chia đều theo request. Vài người dùng
            nặng (admin xuất báo cáo, khách hàng doanh nghiệp sau một IP NAT nếu dùng <code>balance source</code>) dồn hết vào server-1: 80% CPU, trong
            khi server-2 rảnh.
          </p>
        ),
        log: log.warn('server-1 CPU 80% · server-2 CPU 30%'),
      },
      () => {
        clr();
        s.srv[0].load = 80;
        s.srv[1].load = 30;
        s.srv[0].sess = ['abc→An', '+1200'];
        s.srv[0].mark = 'fail';
        s.pkt = null;
        s.hl = ['s0', 's1'];
        s.user.status = 'chậm (s1 quá tải)';
        s.user.tone = 'kernel';
      },
    );
    r.step(
      {
        title: 'Autoscale 2 → 4: server mới chỉ nhận người dùng mới',
        note: (
          <p>
            Autoscaler thêm server-3, server-4. Nhưng mọi người đang dùng đã bị "dính" vào s1, s2 tới khi cookie hết hạn. Server mới chỉ nhận người{' '}
            <b>mới</b> vào: chúng gần như rảnh, server-1 vẫn 78%. Scale ngang mất tác dụng đúng lúc cần nhất. Scale <b>xuống</b> còn tệ hơn: tắt một
            server là đá văng mọi người dùng của nó.
          </p>
        ),
        code: hp('server s3', 'server s4'),
        log: [log.os('autoscaler: +server-3, +server-4'), log.warn('s1 78% · s2 30% · s3 8% · s4 7%')],
      },
      () => {
        clr();
        s.srv[2] = { ...blank(), on: true, load: 8, mark: 'new', sess: ['+40 user mới'] };
        s.srv[3] = { ...blank(), on: true, load: 7, mark: 'new', sess: ['+35 user mới'] };
        s.srv[0].load = 78;
        s.lb.line = 'user cũ vẫn dính s1/s2';
        s.hl = ['lb', 's2', 's3', 's0'];
      },
    );
    r.step(
      {
        title: 'server-1 chết: 1200 người bị đăng xuất, file mất',
        note: (
          <p>
            Server-1 hết RAM và bị kill (hoặc đơn giản là deploy). Health check <code>/healthz</code> thất bại, LB chuyển người của s1 sang server khác,
            nhưng session nằm trong RAM của s1: <b>tất cả</b> bị đăng xuất, giỏ hàng trong session mất, ảnh trên đĩa s1 không còn ai phục vụ. Sticky
            che giấu vấn đề chứ không giải quyết nó.
          </p>
        ),
        code: hp('option httpchk'),
        log: [log.warn('haproxy: s1 DOWN (healthz timeout)'), log.warn('An: SERVERID=s1 không còn → s3 → 401')],
      },
      () => {
        clr();
        s.srv[0].up = false;
        s.srv[0].mark = 'down';
        s.srv[0].load = 0;
        s.srv[2].load = 45;
        s.srv[2].mark = 'fail';
        s.user = { cookies: ['sid=abc', 'SERVERID=s1'], status: '401: phải đăng nhập lại', tone: 'danger' };
        go('ls', 2, 'GET /me → s3', 'danger', 'st5');
        s.hl = ['user', 'lb', 's0', 's2'];
        push('s1 DOWN → GET /me → s3 → 401 ✗', 'danger');
      },
    );
    r.step(
      {
        title: 'Tổng kết: sticky là băng keo, không phải lời giải',
        note: (
          <>
            <p>
              Sticky session hữu ích như bước chuyển tiếp, hoặc cho kết nối thật sự có trạng thái (WebSocket cần quay lại đúng server trong lúc nâng cấp
              kết nối). Nhưng nó mang theo: tải lệch, autoscale kém, server chết là mất phiên, file chung vẫn hỏng.
            </p>
            <p>
              Thử Inputs → <b>Session ra Redis + file ra S3</b> để xem cách làm server thật sự stateless.
            </p>
          </>
        ),
        log: log.warn('sticky: lệch tải · mất phiên khi server chết · file chung vẫn hỏng'),
      },
      () => {
        clr();
        s.pkt = null;
        s.hl = [];
      },
    );
  } else {
    r.step(
      {
        title: 'Session ra Redis: mọi server đọc chung một kho',
        note: (
          <>
            <p>
              Đổi kho session sang Redis (<code>RedisStore</code>, Spring Session, <code>AddStackExchangeRedisCache</code>, scs/redisstore…). Session <code>abc</code> giờ là key <code>sess:abc</code> trong Redis, có TTL
              bằng thời hạn cookie. Server chỉ còn là "máy tính", không giữ gì giữa các request.
            </p>
            <p className="muted">
              Lần chuyển đổi đầu, session cũ trong RAM mất: người dùng đăng nhập lại một lần. Một lựa chọn khác là token tự chứa (JWT), xem bài{' '}
              <a href="#/lesson/auth-session-jwt">Session vs JWT</a>.
            </p>
          </>
        ),
        code: v2('redis', 'store'),
        log: [log.app('session store: MemoryStore → RedisStore'), log.net('An đăng nhập lại → SET sess:abc EX 604800')],
      },
      () => {
        clr();
        s.redis.on = true;
        s.redis.sess = ['sess:abc → An'];
        s.srv[0].sess = [];
        s.user = { cookies: ['sid=abc'], status: 'đã đăng nhập', tone: 'ok' };
        go('sr', 0, 'SET sess:abc', 'kernel', 'sh1');
        s.hl = ['redis', 's0'];
        push('POST /login → s1 → Redis → 200 ✓', 'ok');
      },
    );
    r.step(
      {
        title: 'GET /me → server-2 → đọc Redis → 200',
        note: (
          <p>
            Round-robin vẫn chọn server-2, nhưng giờ server-2 tra <code>sess:abc</code> trong Redis: thấy An → <b>200</b>. Một lần GET Redis tốn
            ~0,3 ms, rẻ hơn nhiều so với cái giá của lỗi chập chờn. Redis cần chạy có replica/failover vì nó trở thành phụ thuộc quan trọng (xem{' '}
            <a href="#/lesson/redis-cache">Redis</a>).
          </p>
        ),
        code: v1('check401'),
        log: [log.net('GET /me → server-2'), log.net('server-2 → redis: GET sess:abc → {userId: An}'), log.ok('200')],
      },
      () => {
        clr();
        s.srv[1].mark = 'hit';
        s.user.status = 'ổn định';
        go('sr', 1, 'GET sess:abc', 'ok', 'sh2');
        s.hl = ['s1', 'redis'];
        push('GET /me → s2 → Redis → 200 ✓', 'ok');
      },
    );
    r.step(
      {
        title: 'File ra object storage (S3): URL không thuộc server nào',
        note: (
          <>
            <p>
              Upload giờ đi thẳng lên S3 (hoặc MinIO, GCS, R2). Server nhận file vào bộ nhớ rồi <code>PutObject</code>; tốt hơn nữa là trả{' '}
              <b>presigned URL</b> để trình duyệt tự PUT lên S3, server không phải chuyển byte nào. URL ảnh trỏ tới CDN/S3, không đi qua server API.
            </p>
            <p>Object storage nhân bản dữ liệu qua nhiều ổ, nhiều zone: không còn chuyện hỏng một ổ là mất ảnh.</p>
          </>
        ),
        code: v2('avatar', 'key', 'put', 'url'),
        log: [log.net('server-1 → s3: PutObject shop-uploads/avatars/An/…jpg'), log.ok('url: https://cdn.shop.vn/avatars/An/…jpg')],
      },
      () => {
        clr();
        s.s3.on = true;
        s.s3.files = ['avatars/An/7f3.jpg', 'products/binh-shoe.jpg'];
        s.srv[0].files = [];
        go('s3', 0, 'PutObject avatar', 'net', 'sh3');
        s.hl = ['s3', 's0'];
        push('POST /avatar → s1 → S3 ✓', 'ok');
      },
    );
    r.step(
      {
        title: 'Autoscale 2 → 4: server mới nhận tải ngay',
        note: (
          <p>
            Autoscaler thêm server-3, server-4 (cùng image, không cần sao chép gì). Ngay khi <code>/healthz</code> trả ok, LB chia đều: mỗi server ~25%.
            Request của An rơi vào s3 vẫn 200, vì s3 đọc session từ Redis như mọi server khác. Scale xuống cũng an toàn: tắt server nào cũng được.
          </p>
        ),
        code: hp('server s3', 'server s4'),
        log: [log.os('autoscaler: +server-3, +server-4 (healthz ok)'), log.ok('tải: 25% · 25% · 25% · 25%'), log.ok('GET /me → s3 → Redis → 200')],
      },
      () => {
        clr();
        s.srv[2] = { ...blank(), on: true, load: 25, mark: 'new' };
        s.srv[3] = { ...blank(), on: true, load: 25, mark: 'new' };
        s.srv[0].load = 25;
        s.srv[1].load = 25;
        s.lb.line = 's1→s2→s3→s4→…';
        go('ls', 2, 'GET /me · sid=abc', 'ok', 'sh4');
        s.hl = ['lb', 's2', 's3'];
        push('GET /me → s3 → Redis → 200 ✓', 'ok');
      },
    );
    r.step(
      {
        title: 'Deploy bản mới: rolling restart, không ai bị đăng xuất',
        note: (
          <p>
            Deploy thay lần lượt từng server: server-2 tạm rời LB, khởi động lại với code mới, healthz ok thì quay lại; tiếp tới server-3… Trong lúc đó
            request của An đi vào các server còn lại và vẫn đọc được <code>sess:abc</code> từ Redis. Không ai bị đăng xuất, không ai thấy lỗi (với điều
            kiện app tắt êm, xem <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>).
          </p>
        ),
        code: hp('option httpchk'),
        log: [log.os('deploy v2: server-2 draining → restart → healthz ok'), log.ok('GET /me → s1 → Redis → 200 (không gián đoạn)')],
      },
      () => {
        clr();
        s.srv[1].up = false;
        s.srv[1].why = 'đang restart (deploy v2)';
        s.srv[1].mark = 'down';
        s.srv[1].load = 0;
        s.srv[0].load = 33;
        s.srv[2].load = 34;
        s.srv[3].load = 33;
        s.srv[0].mark = 'hit';
        go('ls', 0, 'GET /me · sid=abc', 'ok', 'roll');
        s.hl = ['lb', 's1', 's0'];
        push('deploy: s2 restart · GET /me → s1 → 200 ✓', 'ok');
      },
    );
    r.step(
      {
        title: 'server-1 chết: không ai nhận ra',
        note: (
          <p>
            Server-1 bị kill. Health check thất bại, LB ngừng gửi request tới nó sau vài giây. Request của An sang s4: đọc Redis, vẫn đăng nhập; ảnh lấy
            từ CDN/S3, vẫn hiện. Autoscaler tạo máy thay thế. Đây là lý do server stateless được coi là <b>"cattle, not pets"</b>: thay được, không cần
            chăm.
          </p>
        ),
        code: hp('option httpchk'),
        log: [log.warn('haproxy: s1 DOWN'), log.ok('GET /me → s4 → Redis → 200 · ảnh từ CDN 200')],
      },
      () => {
        clr();
        s.srv[0].up = false;
        s.srv[0].mark = 'down';
        s.srv[0].load = 0;
        s.srv[1] = { ...s.srv[1], up: true, why: undefined, mark: null, load: 33 };
        s.srv[2].load = 34;
        s.srv[3].load = 33;
        s.srv[3].mark = 'hit';
        go('ls', 3, 'GET /me → s4', 'ok', 'sh5');
        s.hl = ['lb', 's0', 's3'];
        push('s1 DOWN → GET /me → s4 → 200 ✓', 'ok');
      },
    );
    r.step(
      {
        title: 'Tổng kết: server stateless, state ở dịch vụ chuyên trách',
        note: (
          <>
            <p>
              Session → Redis (hoặc token), file → object storage, dữ liệu → database. Server API chỉ còn code + cấu hình: thêm, bớt, thay thế tuỳ ý. Rà
              thêm các state ẩn: cache trong process (chấp nhận được nếu chỉ là cache), cron job (dùng lock hoặc một worker riêng), rate limit (đếm trong
              Redis), log ghi ra file local (đẩy ra stdout).
            </p>
            <p>Thử chọn Inputs khác để so sánh với cách không sửa và sticky session.</p>
          </>
        ),
        log: log.ok('stateless: scale 2→4, server chết không ảnh hưởng người dùng'),
      },
      () => {
        clr();
        s.pkt = null;
        s.hl = [];
      },
    );
  }

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const U = { x: 20, y: 190, w: 150, h: 150 };
const LB = { x: 236, y: 190, w: 140, h: 150 };
const SX = 496;
const SW = 240;
const SH = 104;
const sy = (i: number) => 52 + i * 120;
const RD = { x: 790, y: 70, w: 150, h: 170 };
const S3B = { x: 790, y: 290, w: 150, h: 170 };

const MARK_TONE: Record<string, Tone> = { new: 'app', hit: 'ok', fail: 'danger', down: 'danger' };

function hopLine(hop: Hop, i: number): [[number, number], [number, number]] {
  if (hop === 'ul') return [[U.x + U.w, U.y + 75], [LB.x, LB.y + 75]];
  if (hop === 'ls') return [[LB.x + LB.w, LB.y + 75], [SX, sy(i) + 52]];
  if (hop === 'sr') return [[SX + SW, sy(i) + 40], [RD.x, RD.y + 100]];
  return [[SX + SW, sy(i) + 70], [S3B.x, S3B.y + 70]];
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const p = s.pkt;
  let pp: [number, number] = [0, 0];
  if (p) {
    const [[x1, y1], [x2, y2]] = hopLine(p.hop, p.srv);
    const f = p.hop === 'ls' ? 0.38 : 0.5;
    pp = [x1 + (x2 - x1) * f, y1 + (y2 - y1) * f];
  }
  const live = s.srv.filter((x) => x.on && x.up).length;
  return (
    <Stage label="Scale ngang với server stateless">
      <Label x={20} y={30} size={16} weight={700}>
        Scale ngang · {live} server đang nhận request
      </Label>

      {/* dây */}
      <Wire from={hopLine('ul', 0)[0]} to={hopLine('ul', 0)[1]} tone="app" active={p?.hop === 'ul' || p?.hop === 'ls'} />
      {s.srv.map((x, i) =>
        x.on ? (
          <Wire
            key={`w${i}`}
            from={hopLine('ls', i)[0]}
            to={hopLine('ls', i)[1]}
            tone={x.up ? 'net' : 'danger'}
            dashed={!(p?.hop === 'ls' && p.srv === i)}
            active={p?.hop === 'ls' && p.srv === i}
          />
        ) : null,
      )}
      {s.srv.map((x, i) =>
        x.on && x.up && s.redis.on ? (
          <Wire key={`r${i}`} from={hopLine('sr', i)[0]} to={hopLine('sr', i)[1]} tone="kernel" dashed={!(p?.hop === 'sr' && p.srv === i)} active={p?.hop === 'sr' && p.srv === i} />
        ) : null,
      )}
      {s.srv.map((x, i) =>
        x.on && x.up && s.s3.on ? (
          <Wire key={`s${i}`} from={hopLine('s3', i)[0]} to={hopLine('s3', i)[1]} tone="hw" dashed={!(p?.hop === 's3' && p.srv === i)} active={p?.hop === 's3' && p.srv === i} />
        ) : null,
      )}

      {/* người dùng */}
      <Box x={U.x} y={U.y} w={U.w} h={U.h} title="Trình duyệt An" sub="cookie gửi kèm:" tone="app" active={s.hl.includes('user')}>
        {s.user.cookies.length === 0 && (
          <text x={12} y={66} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            (chưa có)
          </text>
        )}
        {s.user.cookies.map((c, i) => (
          <Pill key={c} x={10} y={48 + i * 25} text={c} tone="kernel" />
        ))}
        <text x={12} y={130} className={`label tone-${s.user.tone} tone-text`} fontSize={13.5} fontWeight={600}>
          {s.user.status}
        </text>
      </Box>

      {/* LB */}
      <Box x={LB.x} y={LB.y} w={LB.w} h={LB.h} title="Load balancer" sub="HAProxy" tone="net" active={s.hl.includes('lb')}>
        <Pill x={10} y={50} text={s.lb.algo} tone={s.lb.tone} solid={s.lb.tone !== 'muted'} />
        <text x={12} y={100} className="label" fontSize={12.5}>
          {s.lb.line}
        </text>
      </Box>

      {/* servers */}
      {s.srv.map((x, i) => {
        if (!x.on)
          return (
            <Box key={`s${i}`} x={SX} y={sy(i)} w={SW} h={SH} title={`server-${i + 1}`} sub="(chưa có)" tone="muted" dashed dim />
          );
        const t: Tone = !x.up ? 'danger' : x.mark ? MARK_TONE[x.mark] : 'app';
        const loadTone = x.load >= 75 ? 'var(--c-danger)' : x.load >= 50 ? 'var(--c-kernel)' : 'var(--c-ok)';
        return (
          <Box
            key={`s${i}`}
            x={SX}
            y={sy(i)}
            w={SW}
            h={SH}
            title={`server-${i + 1}`}
            sub={x.up ? `10.0.1.1${i + 1}:3000` : (x.why ?? 'DOWN (bị kill)')}
            tone={t}
            active={s.hl.includes(`s${i}`)}
            dim={!x.up}
          >
            <rect x={140} y={11} width={88} height={11} rx={3} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
            <rect x={140} y={11} width={(88 * x.load) / 100} height={11} rx={3} style={{ fill: loadTone, opacity: 0.8, transition: 'width .4s' }} />
            <text x={228} y={38} className="label mono" fontSize={11} textAnchor="end" style={{ fill: 'var(--muted)' }}>
              CPU {x.load}%
            </text>
            <text x={12} y={64} className="label mono" fontSize={11}>
              {x.l1 ?? `RAM session: ${x.sess.length ? x.sess.join(', ') : '—'}`}
            </text>
            <text x={12} y={86} className="label mono" fontSize={11}>
              {x.l2 ?? `đĩa uploads: ${x.files.length ? x.files.join(', ') : '—'}`}
            </text>
          </Box>
        );
      })}

      {/* kho chung */}
      <Box
        x={RD.x}
        y={RD.y}
        w={RD.w}
        h={RD.h}
        title="Redis"
        sub={s.redis.on ? 'session dùng chung' : '(chưa dùng)'}
        tone="kernel"
        dashed={!s.redis.on}
        dim={!s.redis.on}
        active={s.hl.includes('redis')}
      >
        {s.redis.sess.map((k, i) => (
          <text key={k} x={12} y={66 + i * 18} className="label mono" fontSize={11}>
            {k}
          </text>
        ))}
        {s.redis.on && (
          <text x={12} y={150} className="label" fontSize={12.5} style={{ fill: 'var(--muted)' }}>
            TTL = hạn cookie
          </text>
        )}
      </Box>
      <Box
        x={S3B.x}
        y={S3B.y}
        w={S3B.w}
        h={S3B.h}
        title="S3 / object storage"
        sub={s.s3.on ? 'file dùng chung' : '(chưa dùng)'}
        tone="hw"
        dashed={!s.s3.on}
        dim={!s.s3.on}
        active={s.hl.includes('s3')}
      >
        {s.s3.files.map((k, i) => (
          <text key={k} x={12} y={66 + i * 18} className="label mono" fontSize={10.5}>
            {k}
          </text>
        ))}
        {s.s3.on && (
          <text x={12} y={150} className="label" fontSize={12.5} style={{ fill: 'var(--muted)' }}>
            phục vụ qua CDN
          </text>
        )}
      </Box>

      {/* lịch sử */}
      <Label x={20} y={388} size={13.5} weight={600}>
        Kết quả gần đây
      </Label>
      {s.hist.length === 0 && (
        <Label x={20} y={410} size={12.5} tone="muted">
          (chưa có request)
        </Label>
      )}
      {s.hist.map((h, i) => (
        <Label key={i} x={20} y={410 + i * 22} size={11.5} mono tone={h.tone}>
          {h.text}
        </Label>
      ))}

      {p && <Packet key={p.key} x={pp[0]} y={pp[1]} layers={[{ text: p.text, tone: p.tone }]} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao phải stateless?</h2>
      <p>
        Có hai cách tăng sức chịu tải: <b>scale dọc</b> (máy to hơn) và <b>scale ngang</b> (thêm máy). Scale dọc đơn giản nhưng có trần, đắt dần, và
        vẫn là một điểm chết. Scale ngang gần như không có trần, chịu được một máy hỏng, và cho phép autoscale theo giờ cao điểm. Điều kiện duy nhất:{' '}
        <b>bất kỳ server nào cũng xử lý được bất kỳ request nào</b>. Tức là server không được giữ state cần cho request sau.
      </p>

      <h2>State hay "trốn" ở đâu</h2>
      <table>
        <thead>
          <tr>
            <th>State</th>
            <th>Triệu chứng khi có nhiều server</th>
            <th>Chuyển đi đâu</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Session trong RAM (MemoryStore, HttpSession)</td>
            <td>Bị đăng xuất ngẫu nhiên, mất giỏ hàng khi deploy</td>
            <td>Redis / Memcached / DB, hoặc token tự chứa (JWT)</td>
          </tr>
          <tr>
            <td>File upload trên đĩa local</td>
            <td>Ảnh 404 ngẫu nhiên, mất file khi thay máy</td>
            <td>S3, GCS, MinIO + CDN; presigned URL</td>
          </tr>
          <tr>
            <td>Cache trong process</td>
            <td>Mỗi server thấy dữ liệu khác nhau sau khi cập nhật</td>
            <td>Redis dùng chung, hoặc TTL ngắn + chấp nhận lệch</td>
          </tr>
          <tr>
            <td>Bộ đếm rate limit trong RAM</td>
            <td>Giới hạn thực tế nhân lên theo số server</td>
            <td>Đếm trong Redis (INCR + EXPIRE)</td>
          </tr>
          <tr>
            <td>Cron job trong app</td>
            <td>Gửi email trùng N lần</td>
            <td>Worker riêng, hoặc lock phân tán</td>
          </tr>
          <tr>
            <td>WebSocket</td>
            <td>Tin nhắn không tới người đang nối ở server khác</td>
            <td>Pub/sub (Redis, Kafka) giữa các server</td>
          </tr>
        </tbody>
      </table>

      <h2>Sticky session: khi nào dùng, cái giá là gì</h2>
      <ul>
        <li>
          <b>Cách hoạt động</b>: LB gắn cookie (<code>SERVERID</code>) hoặc băm IP nguồn để luôn gửi một người về cùng server.
        </li>
        <li>
          <b>Dùng được khi</b>: chuyển đổi tạm thời từ hệ thống cũ; giao thức cần quay lại đúng server (WebSocket qua long-polling của Socket.IO,
          upload nhiều phần lưu tạm).
        </li>
        <li>
          <b>Cái giá</b>: tải lệch; server mới chỉ nhận người mới; scale xuống hay deploy là đá người dùng ra; server chết là mất phiên; dữ liệu dùng
          chung (file) vẫn hỏng; IP hash lệch nặng khi nhiều người sau cùng một NAT.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Test trên máy dev với 1 tiến trình, mọi thứ xanh; lên production 3 pod thì lỗi chập chờn. Hãy chạy thử 2 instance ở local/staging.</li>
        <li>
          Chạy Node với <code>cluster</code> hoặc PM2 nhiều worker trên <b>cùng một máy</b> cũng gặp y hệt vấn đề session trong RAM.
        </li>
        <li>Đưa session vào Redis nhưng Redis chạy một node không replica: thành điểm chết mới của cả hệ thống.</li>
        <li>Lưu cả object lớn (giỏ hàng 200 món, quyền hạn) vào session: mỗi request kéo nhiều KB từ Redis. Session chỉ nên giữ id.</li>
        <li>Ghi log ra file trên container: container bị thay là mất log. Ghi ra stdout và để hạ tầng thu gom.</li>
      </ul>

      <h2>Tự kiểm tra</h2>
      <pre>
        <code>{`# Chạy 2 instance sau một LB ở local và đăng nhập thử
docker compose up --scale api=2
# Xem request rơi vào server nào
curl -s -c jar -b jar https://localhost/me -H "X-Debug: 1" -i | grep -i x-served-by
# Session thật sự nằm trong Redis chưa?
redis-cli --scan --pattern 'sess:*' | head
redis-cli TTL sess:abc
# Server có ghi file local không?
find / -newer /tmp/start -type f -path '*upload*' 2>/dev/null`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/load-balancing">Load balancing</a> (thuật toán chia tải, health check),{' '}
        <a href="#/lesson/auth-session-jwt">Session vs JWT</a>, <a href="#/lesson/redis-cache">Redis</a>, <a href="#/lesson/cdn">CDN</a> (phục vụ file
        từ S3), <a href="#/lesson/k8s-ingress-hpa">Ingress, probe &amp; HPA</a> (autoscale trên Kubernetes),{' '}
        <a href="#/lesson/graceful-shutdown">Graceful shutdown</a> (tắt server mà không rớt request).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'stateless-scaling',
  section: 'scale',
  order: 723,
  level: 'Middle',
  title: 'Scale ngang: server stateless',
  short: 'Scale ngang',
  summary: 'Thêm server phía sau load balancer chỉ hiệu quả khi server không giữ state. Chuyển session ra Redis, file ra object storage.',
  code: [
    { name: 'app-v1', lang: 'go', source: '', variants: APP_V1, caption: 'Bản 1 server: session trong RAM, file trên đĩa' },
    { name: 'app-stateless', lang: 'go', source: '', variants: APP_V2, caption: 'Bản stateless: Redis + S3' },
    { name: 'haproxy.cfg', lang: 'text', source: HAPROXY, caption: 'Load balancer, sticky cookie, health check' },
  ],
  inputs: [
    {
      key: 'fix',
      label: 'Cách xử lý state',
      type: 'select',
      options: [
        { value: 'none', label: 'Không sửa (session RAM, file đĩa local)' },
        { value: 'sticky', label: 'Sticky session ở load balancer' },
        { value: 'shared', label: 'Session ra Redis + file ra S3' },
      ],
      hint: 'Áp dụng sau khi thấy lỗi với 2 server',
    },
  ],
  defaults: { fix: 'shared' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người dùng · server' },
    { tone: 'net', label: 'Load balancer' },
    { tone: 'kernel', label: 'Redis · cookie' },
    { tone: 'hw', label: 'Object storage (S3)' },
    { tone: 'ok', label: 'Request thành công' },
    { tone: 'danger', label: '401 / 404 · server chết' },
  ],
};

export default lesson;
