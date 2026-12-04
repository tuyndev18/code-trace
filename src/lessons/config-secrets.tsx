import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Line = [string, Tone];
type LayerId = 'flag' | 'env' | 'file' | 'def';

interface Layer {
  id: LayerId;
  title: string;
  lines: Line[];
}

interface Panel {
  title: string;
  sub: string;
  tone: Tone;
  lines: Line[];
  active: boolean;
}

interface Eff {
  k: string;
  v: string;
  src: string;
  ok: string;
}

interface S {
  layers: Layer[];
  hlLayer: LayerId[];
  eff: Eff[];
  effHl: number[];
  proc: Panel;
  side: Panel;
  events: [string, string][];
  status: [string, Tone];
}

type Env = 'dev' | 'staging' | 'prod';
type Scn = 'boot' | 'missing' | 'leak' | 'rotate';

interface EnvData {
  file: string;
  logFile: string;
  logEnv: string | null;
  redis: string;
  db: string;
  key: string;
  keyTail: string;
  flagPort: number | null;
  envFrom: string;
  store: string;
}

const ENVS: Record<Env, EnvData> = {
  dev: {
    file: 'config/dev.yaml',
    logFile: 'debug',
    logEnv: null,
    redis: 'redis://localhost:6379',
    db: 'postgres://dev:***@localhost/orders',
    key: 'sk_test_***4eC3',
    keyTail: '4eC3',
    flagPort: 3000,
    envFrom: '.env (gitignore) qua docker compose',
    store: '.env trên laptop',
  },
  staging: {
    file: 'config/staging.yaml',
    logFile: 'info',
    logEnv: 'debug',
    redis: 'redis://redis-stg:6379',
    db: 'postgres://app_blue:***@pg-stg/orders',
    key: 'sk_test_***9xQa',
    keyTail: '9xQa',
    flagPort: null,
    envFrom: 'K8s Secret ← AWS Secrets Manager',
    store: 'AWS Secrets Manager',
  },
  prod: {
    file: 'config/prod.yaml',
    logFile: 'warn',
    logEnv: null,
    redis: 'redis://redis-prod:6379',
    db: 'postgres://app_blue:***@pg-prod/orders',
    key: 'sk_live_***7Hd2',
    keyTail: '7Hd2',
    flagPort: null,
    envFrom: 'K8s Secret ← AWS Secrets Manager',
    store: 'AWS Secrets Manager',
  },
};

const CONFIG: CodeFile['variants'] = {
  go: {
    file: 'config.go',
    source: `type Config struct {
	Port        int    \`yaml:"port"\`
	LogLevel    string \`yaml:"log_level"\`
	RedisURL    string \`yaml:"redis_url"\`
	DatabaseURL string \`yaml:"-"\` // secret: chỉ nhận từ env, không bao giờ từ file
	PaymentKey  string \`yaml:"-"\`
}

func Load(args []string) (*Config, error) {
	c := &Config{Port: 8080, LogLevel: "info"} // ① mặc định trong code «defaults»
	if b, err := os.ReadFile("config/" + os.Getenv("APP_ENV") + ".yaml"); err == nil { «file»
		if err := yaml.Unmarshal(b, c); err != nil { return nil, fmt.Errorf("config file: %w", err) } «file»
	}
	set := func(k string, dst *string) { if v, ok := os.LookupEnv(k); ok { *dst = v } } «env»
	set("LOG_LEVEL", &c.LogLevel); set("REDIS_URL", &c.RedisURL) // ③ env đè file «env»
	set("DATABASE_URL", &c.DatabaseURL); set("PAYMENT_API_KEY", &c.PaymentKey) «env»
	fs := flag.NewFlagSet("orders-api", flag.ContinueOnError) «flag»
	fs.IntVar(&c.Port, "port", c.Port, "cổng HTTP") // ④ flag đè tất cả «flag»
	if err := fs.Parse(args); err != nil { return nil, err } «flag»
	var errs []error «validate»
	for k, v := range map[string]string{"DATABASE_URL": c.DatabaseURL, "REDIS_URL": c.RedisURL, "PAYMENT_API_KEY": c.PaymentKey} { «validate»
		if v == "" { errs = append(errs, fmt.Errorf("thiếu %s", k)) } «validate»
	}
	if c.Port < 1 || c.Port > 65535 { errs = append(errs, fmt.Errorf("PORT=%d ngoài 1..65535", c.Port)) } «validate»
	return c, errors.Join(errs...) // gom mọi lỗi một lần, không dừng ở lỗi đầu «validate»
}

func main() {
	cfg, err := config.Load(os.Args[1:])
	if err != nil { «failfast»
		slog.Error("config không hợp lệ", "err", err); os.Exit(1) // chết trước khi mở cổng «failfast»
	}
	slog.Info("config", "port", cfg.Port, "db", redact(cfg.DatabaseURL), "payment_key", mask(cfg.PaymentKey)) «mask»
	// ... mở pool DB, rồi mới ListenAndServe
}
`,
  },
  node: {
    file: 'config.ts',
    source: `import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

const Schema = z.object({ «validate»
  PORT: z.coerce.number().int().min(1).max(65535), «validate»
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']), «validate»
  REDIS_URL: z.string().url(), «validate»
  DATABASE_URL: z.string().startsWith('postgres://'), «validate»
  PAYMENT_API_KEY: z.string().regex(/^sk_(test|live)_/), «validate»
});

export function loadConfig() {
  const defaults = { PORT: 8080, LOG_LEVEL: 'info' }; // ① «defaults»
  const path = \`config/\${process.env.APP_ENV ?? 'dev'}.yaml\`; // ② «file»
  const file = existsSync(path) ? parseYaml(readFileSync(path, 'utf8')) : {}; «file»
  const keys = Object.keys(Schema.shape); // ③ chỉ lấy biến mình khai báo «env»
  const env = Object.fromEntries(keys.filter((k) => k in process.env).map((k) => [k, process.env[k]])); «env»
  const { values } = parseArgs({ options: { port: { type: 'string' } }, strict: false }); // ④ «flag»
  const flags = values.port ? { PORT: values.port } : {}; «flag»
  const res = Schema.safeParse({ ...defaults, ...file, ...env, ...flags }); // lớp sau đè lớp trước «validate»
  if (!res.success) { «failfast»
    // chỉ in tên biến và lý do, không in giá trị «failfast»
    console.error('config không hợp lệ:', res.error.issues.map((i) => \`\${i.path.join('.')}: \${i.message}\`)); «failfast»
    process.exit(1); «failfast»
  }
  const c = res.data;
  console.info('config', { ...c, DATABASE_URL: c.DATABASE_URL.replace(/:[^:@/]+@/, ':***@'), «mask»
    PAYMENT_API_KEY: '***' + c.PAYMENT_API_KEY.slice(-4) }); «mask»
  return c;
}
`,
  },
  java: {
    file: 'AppConfig.java',
    source: `// Spring Boot tự xếp lớp (sau đè trước): @DefaultValue < application-{profile}.yaml < biến môi trường < --tham-số
// application.yaml: app.database-url: \${DATABASE_URL:}  app.payment-api-key: \${PAYMENT_API_KEY:}
@Validated
@ConfigurationProperties(prefix = "app")
public record AppConfig(
    @DefaultValue("8080") @Min(1) @Max(65535) int port, «defaults,validate»
    @DefaultValue("info") @Pattern(regexp = "debug|info|warn|error") String logLevel, «defaults,validate»
    @NotBlank String redisUrl,          // application-prod.yaml: app.redis-url «file,validate»
    @NotBlank String databaseUrl,       // từ env DATABASE_URL «env,validate»
    @NotBlank @Pattern(regexp = "sk_(test|live)_.+") String paymentApiKey «env,validate»
) {
    @Override public String toString() { // log và /actuator/configprops không lộ secret «mask»
        return "AppConfig[port=%d, logLevel=%s, db=%s, paymentApiKey=***%s]".formatted(port, logLevel, «mask»
            databaseUrl.replaceAll(":[^:@/]+@", ":***@"), paymentApiKey.substring(paymentApiKey.length() - 4)); «mask»
    }
}

@SpringBootApplication
@ConfigurationPropertiesScan
public class OrdersApi {
    public static void main(String[] args) { // args có --app.port=3000: lớp cao nhất «flag»
        // binding/validate lỗi → BindValidationException, context không lên, chưa mở cổng «failfast»
        SpringApplication.run(OrdersApi.class, args); «failfast»
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `var builder = WebApplication.CreateBuilder(args); // nạp sẵn các lớp, sau đè trước: «flag»
// appsettings.json < appsettings.{Environment}.json < biến môi trường < args (--Port=3000) «defaults,file,env,flag»
builder.Services.AddOptions<AppConfig>()
    .Bind(builder.Configuration) «env»
    .ValidateDataAnnotations() «validate»
    .Validate(c => c.PaymentApiKey.StartsWith("sk_"), "PAYMENT_API_KEY sai định dạng") «validate»
    .ValidateOnStart(); // lỗi → OptionsValidationException khi khởi động, chưa mở cổng «failfast»

var app = builder.Build();
var cfg = app.Services.GetRequiredService<IOptions<AppConfig>>().Value; «failfast»
app.Logger.LogInformation("config {Config}", cfg); // dùng ToString() đã che «mask»
app.Run($"http://0.0.0.0:{cfg.Port}");

public sealed record AppConfig
{
    [Range(1, 65535)] public int Port { get; init; } = 8080; «defaults,validate»
    [AllowedValues("debug", "info", "warn", "error")] public string LogLevel { get; init; } = "info"; «defaults,validate»
    [Required] public string RedisUrl { get; init; } = ""; // appsettings.Production.json «file,validate»
    [Required, ConfigurationKeyName("DATABASE_URL")] public string DatabaseUrl { get; init; } = ""; «env,validate»
    [Required, ConfigurationKeyName("PAYMENT_API_KEY")] public string PaymentApiKey { get; init; } = ""; «env,validate»

    public override string ToString() => «mask»
        $"Port={Port}, LogLevel={LogLevel}, Db={Regex.Replace(DatabaseUrl, ":[^:@/]+@", ":***@")}, Key=***{PaymentApiKey[^4..]}"; «mask»
}
`,
  },
  rust: {
    file: 'settings.rs',
    source: `use config::{Config, Environment, File};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct AppConfig {
    pub port: u16,
    pub log_level: String,
    pub redis_url: String,
    pub database_url: String,
    pub payment_api_key: String,
}

pub fn load(port_flag: Option<u16>) -> Result<AppConfig, Box<dyn std::error::Error>> {
    let env = std::env::var("APP_ENV").unwrap_or_else(|_| "dev".into());
    let c: AppConfig = Config::builder()
        .set_default("port", 8080)?.set_default("log_level", "info")? // ① «defaults»
        .add_source(File::with_name(&format!("config/{env}")).required(false)) // ② «file»
        .add_source(Environment::default()) // ③ DATABASE_URL -> database_url «env»
        .set_override_option("port", port_flag)? // ④ --port đè tất cả «flag»
        .build()?
        .try_deserialize()?; // thiếu biến → "missing field database_url" «validate»
    let mut errs = Vec::new(); «validate»
    if c.database_url.is_empty() { errs.push("DATABASE_URL rỗng"); } «validate»
    if !c.payment_api_key.starts_with("sk_") { errs.push("PAYMENT_API_KEY sai định dạng"); } «validate»
    if !errs.is_empty() { return Err(errs.join("; ").into()); } «validate»
    Ok(c)
}

#[tokio::main]
async fn main() {
    let cfg = settings::load(parse_port_flag()).unwrap_or_else(|e| { «failfast»
        eprintln!("config không hợp lệ: {e}"); std::process::exit(1) // trước khi bind cổng «failfast»
    });
    tracing::info!(port = cfg.port, db = %redact(&cfg.database_url), key = %mask(&cfg.payment_api_key), "config"); «mask»
}
`,
  },
};

const OPS = `# 1. Xem env của tiến trình (cẩn thận: lệnh env in cả secret)
docker exec orders-api env | grep -vE 'KEY|SECRET|PASSWORD|DATABASE_URL'
kubectl get secret orders-api -o yaml          # data: chỉ là base64
echo 'c2tfbGl2ZV81MUh4N0hkMg==' | base64 -d      # ai đọc được Secret là có khoá

# 2. Secret đã lọt vào Git chưa?
git log -p --all -- .env | grep -n 'sk_live_'
gitleaks detect --source . --log-opts="--all"

# 3. Lộ rồi: xoay khoá trước, dọn lịch sử sau
aws secretsmanager put-secret-value --secret-id prod/orders-api --secret-string file://new.json
kubectl rollout restart deploy/orders-api && kubectl rollout status deploy/orders-api

# 4. Xoay mật khẩu DB không downtime: hai role luân phiên
psql -d orders -c '\\password app_green'        # gõ mật khẩu mới, không lộ vào history
psql -d orders -c "ALTER ROLE app_green LOGIN"
psql -d orders -c "SELECT usename, count(*) FROM pg_stat_activity WHERE datname='orders' GROUP BY 1"
psql -d orders -c "ALTER ROLE app_blue NOLOGIN"
`;

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const env: Env = (['dev', 'staging', 'prod'].includes(String(inputs.env)) ? String(inputs.env) : 'prod') as Env;
  const scn: Scn = (['boot', 'missing', 'leak', 'rotate'].includes(String(inputs.scenario)) ? String(inputs.scenario) : 'boot') as Scn;
  const E = ENVS[env];
  const isDev = env === 'dev';
  const port = E.flagPort ?? 8080;
  const logLevel = E.logEnv ?? E.logFile;
  const dbKey = scn === 'missing' ? 'DB_URL' : 'DATABASE_URL';

  const envLines: Line[] = [
    [`${dbKey}=${E.db}`, scn === 'missing' ? 'danger' : 'app'],
    [`PAYMENT_API_KEY=${E.key}`, 'app'],
  ];
  if (E.logEnv) envLines.push([`LOG_LEVEL=${E.logEnv}`, 'app']);

  const r = recorder<S>({
    layers: [
      { id: 'flag', title: '④ Flag dòng lệnh', lines: [] },
      { id: 'env', title: '③ Biến môi trường', lines: [] },
      { id: 'file', title: `② File ${E.file}`, lines: [] },
      { id: 'def', title: '① Mặc định trong code', lines: [] },
    ],
    hlLayer: [],
    eff: [],
    effHl: [],
    proc: {
      title: 'orders-api',
      sub: `ENV=${env} · image 1.43.0`,
      tone: 'muted',
      lines: [
        ['image sha256:9f3c… giống hệt', 'muted'],
        ['ở dev, staging và prod', 'muted'],
      ],
      active: false,
    },
    side: {
      title: 'Ba môi trường',
      sub: 'cùng code, khác cấu hình',
      tone: 'dns',
      lines: [
        ['dev     laptop, docker compose', env === 'dev' ? 'dns' : 'muted'],
        ['staging K8s, dữ liệu giả', env === 'staging' ? 'dns' : 'muted'],
        ['prod    K8s, tiền thật', env === 'prod' ? 'dns' : 'muted'],
      ],
      active: false,
    },
    events: [],
    status: ['đang khởi động', 'muted'],
  });

  // Kịch bản lộ khoá xảy ra buổi chiều (16:40 commit), các kịch bản khác lúc 02:14 đêm deploy
  let clock = scn === 'leak' ? 16 * 60 + 38 : 2 * 60 + 14;
  const T = () => {
    const h = Math.floor(clock / 60);
    const m = clock % 60;
    clock += 1;
    return `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`;
  };
  const ev = (st: S, text: string) => {
    st.events.push([T(), text]);
    if (st.events.length > 3) st.events.shift();
  };
  const layer = (st: S, id: LayerId) => st.layers.find((l) => l.id === id)!;

  /* ---------- Phần chung ---------- */
  r.step({
    title: `Một image, ba môi trường (đang xem: ${env})`,
    note: (
      <>
        <p>
          <code>orders-api</code> phiên bản 1.43.0 được build <b>một lần</b> thành một image, rồi chạy ở dev, staging và prod. Thứ khác nhau
          giữa các môi trường (địa chỉ DB, mức log, khoá thanh toán) phải nằm <b>ngoài</b> image: đó là cấu hình. Nguyên tắc 12-factor: cấu hình
          lấy từ môi trường, không build lại image cho từng nơi.
        </p>
        <p>
          Nếu nhét mật khẩu prod vào image thì mọi máy từng <code>docker pull</code>, mọi registry mirror đều có mật khẩu đó.
        </p>
      </>
    ),
    log: log.app(`APP_ENV=${env} ./orders-api`),
  });

  r.step(
    {
      title: '① Mặc định trong code: chạy được ngay',
      note: (
        <>
          <p>
            Lớp thấp nhất: giá trị mặc định viết trong code, an toàn cho mọi môi trường: <code>PORT=8080</code>, <code>LOG_LEVEL=info</code>.
          </p>
          <p>
            Chỉ để mặc định cho thứ <b>không nhạy cảm và có giá trị hợp lý</b>. Đừng bao giờ để mặc định{' '}
            <code>DATABASE_URL=postgres://localhost</code>: quên cấu hình ở prod, app sẽ âm thầm tìm DB ở localhost thay vì báo lỗi.
          </p>
        </>
      ),
      code: 'config:@defaults',
    },
    (st) => {
      layer(st, 'def').lines = [
        ['PORT=8080', 'app'],
        ['LOG_LEVEL=info', 'app'],
      ];
      st.hlLayer = ['def'];
    },
  );

  r.step(
    {
      title: `② File ${E.file}: thứ khác nhau nhưng không bí mật`,
      note: (
        <>
          <p>
            File theo môi trường, <b>được commit vào Git</b>, chứa cấu hình không bí mật: mức log, URL Redis, timeout, kích thước pool. Review
            được trong PR, xem được lịch sử ai đổi gì.
          </p>
          <p>
            Ở {env}: <code>LOG_LEVEL={E.logFile}</code>, <code>REDIS_URL={E.redis}</code>. Không có mật khẩu nào trong file này; trong code Go,
            trường secret có tag <code>yaml:&quot;-&quot;</code> nên file có ghi cũng bị bỏ qua.
          </p>
        </>
      ),
      code: 'config:@file',
    },
    (st) => {
      layer(st, 'file').lines = [
        [`LOG_LEVEL=${E.logFile}`, 'app'],
        [`REDIS_URL=${E.redis}`, 'app'],
      ];
      st.hlLayer = ['file'];
    },
  );

  r.step(
    {
      title: '③ Biến môi trường: nơi secret đi vào',
      note: (
        <>
          <p>
            Secret (<code>DATABASE_URL</code>, <code>PAYMENT_API_KEY</code>) đến qua biến môi trường. Ở {env}, chúng đến từ:{' '}
            <b>{E.envFrom}</b>.{' '}
            {isDev
              ? 'File .env nằm trong .gitignore, mỗi lập trình viên tự có, chỉ chứa khoá test.'
              : 'External Secrets Operator đọc Secrets Manager và tạo K8s Secret; Deployment gắn vào container bằng envFrom.'}
          </p>
          <p>
            {scn === 'missing' ? (
              <>
                Bản 1.43.0 sửa Helm chart: ai đó &quot;cho gọn&quot; đổi tên biến thành <code>DB_URL</code>. App vẫn đọc{' '}
                <code>DATABASE_URL</code>. Không ai để ý trong review.
              </>
            ) : E.logEnv ? (
              <>
                Staging đang đặt thêm <code>LOG_LEVEL=debug</code> để điều tra một lỗi: env đè giá trị <code>info</code> của file mà không cần
                sửa file hay build lại.
              </>
            ) : (
              <>Biến môi trường đè được mọi giá trị trong file: đó là cách đổi nhanh một tham số mà không sửa Git.</>
            )}
          </p>
        </>
      ),
      code: 'config:@env',
    },
    (st) => {
      layer(st, 'env').lines = envLines;
      st.hlLayer = ['env'];
    },
  );

  r.step(
    {
      title: '④ Flag dòng lệnh: cao nhất, cho lúc chạy tay',
      note: (
        <>
          <p>
            Flag thắng mọi lớp khác. Hợp cho lúc chạy tay hoặc debug: <code>go run . --port 3000</code> khi cổng 8080 trên laptop đã bị chiếm.
          </p>
          <p>
            {E.flagPort
              ? 'Ở dev đang có --port=3000.'
              : `Ở ${env} không dùng flag: mọi thứ khai báo trong manifest, không ai gõ tay lệnh khởi động trên server.`}{' '}
            Đừng truyền secret qua flag: tham số dòng lệnh hiện trong <code>ps aux</code> cho mọi user trên máy.
          </p>
        </>
      ),
      code: 'config:@flag',
    },
    (st) => {
      layer(st, 'flag').lines = E.flagPort ? [['--port=3000', 'app']] : [['(không dùng ở môi trường này)', 'muted']];
      st.hlLayer = ['flag'];
    },
  );

  const effRows = (): Eff[] => [
    { k: 'PORT', v: String(port), src: E.flagPort ? '④ flag' : '① code', ok: '' },
    { k: 'LOG_LEVEL', v: logLevel, src: E.logEnv ? '③ env' : '② file', ok: '' },
    { k: 'REDIS_URL', v: E.redis, src: '② file', ok: '' },
    { k: 'DATABASE_URL', v: scn === 'missing' ? '(trống)' : E.db, src: scn === 'missing' ? '-' : '③ env', ok: '' },
    { k: 'PAYMENT_API_KEY', v: E.key, src: '③ env', ok: '' },
  ];
  r.step(
    {
      title: 'Gộp: lớp cao đè lớp thấp',
      note: (
        <>
          <p>
            Thứ tự ưu tiên: <b>mặc định &lt; file &lt; env &lt; flag</b>. Bảng bên phải là cấu hình hiệu lực, kèm cột <b>nguồn</b>: khi có sự
            cố, câu hỏi đầu tiên luôn là &quot;giá trị này lấy từ đâu?&quot;.
            {E.flagPort ? ' PORT = 3000 vì flag đè mặc định 8080.' : ''}
            {E.logEnv ? ' LOG_LEVEL = debug vì env đè file.' : ''}
          </p>
          <p>
            {scn === 'missing'
              ? 'DATABASE_URL trống: không lớp nào đặt nó, vì env chỉ có DB_URL. Code chỉ đọc đúng tên mình khai báo.'
              : 'Spring Boot và ASP.NET Core có sẵn thứ tự này; Go, Node, Rust tự ghép như code bên cạnh.'}
          </p>
        </>
      ),
      code: 'config:@env,@flag',
      log: log.app(`config merged: ${effRows().length} keys`),
    },
    (st) => {
      st.hlLayer = ['flag', 'env', 'file', 'def'];
      st.eff = effRows();
      st.effHl = scn === 'missing' ? [3] : [];
    },
  );

  const validateOk = (st: S) => {
    st.eff = st.eff.map((e) => ({ ...e, ok: '✓' }));
  };

  /* ---------- Kịch bản thiếu biến ---------- */
  if (scn === 'missing') {
    r.step(
      {
        title: 'Nếu không validate: app vẫn khởi động',
        note: (
          <>
            <p>
              Giả sử code chỉ đọc <code>os.Getenv(&quot;DATABASE_URL&quot;)</code> rồi dùng. Pool DB được tạo kiểu lazy: chưa kết nối cho tới
              khi có query đầu tiên. App mở cổng, <code>/healthz</code> trả 200 vì nó không chạm DB.
            </p>
            <p>
              {isDev
                ? 'Trên laptop, bạn chỉ thấy lỗi khi bấm vào trang đầu tiên.'
                : 'Kubernetes thấy readiness OK, rolling update tiếp tục: pod mới lên, pod cũ (đang chạy tốt) bị xoá dần.'}
            </p>
          </>
        ),
        code: 'config:@env',
        log: log.app('listening on :8080 (DATABASE_URL="")'),
      },
      (st) => {
        st.hlLayer = [];
        st.effHl = [3];
        st.proc = {
          title: 'orders-api (không validate)',
          sub: 'Running · readiness 200',
          tone: 'app',
          active: true,
          lines: [
            ['GET /healthz → 200', 'ok'],
            ['pool DB: chưa kết nối (lazy)', 'muted'],
          ],
        };
        st.side = {
          title: 'Rolling update',
          sub: 'maxUnavailable 0, maxSurge 1',
          tone: 'kernel',
          active: true,
          lines: [
            ['pod mới 1.43  Running 3/3', 'app'],
            ['pod cũ 1.42   đã xoá 3/3', 'muted'],
          ],
        };
        ev(st, `rollout 1.43.0 thành công (${env})`);
        st.status = ['trông có vẻ ổn', 'app'];
      },
    );
    r.step(
      {
        title: 'Request đầu tiên chạm DB: 500',
        note: (
          <>
            <p>
              Khách đặt đơn, handler gọi DB, driver báo <code>dial tcp: missing address</code>. Lỗi xuất hiện <b>xa nơi gây ra</b>: log nói về
              mạng, không ai nghĩ ngay tới một biến môi trường đổi tên.
            </p>
            <p>Nguy hiểm hơn: các endpoint không chạm DB vẫn chạy, nên dashboard chỉ báo lỗi một phần và cảnh báo đến chậm.</p>
          </>
        ),
        code: 'config:@env',
        log: log.warn('POST /orders 500: dial tcp: missing address'),
      },
      (st) => {
        st.proc.lines = [
          ['GET /healthz → 200', 'ok'],
          ['POST /orders → 500', 'danger'],
          ['dial tcp: missing address', 'danger'],
        ];
        st.proc.tone = 'danger';
        ev(st, 'POST /orders 500 dial tcp: missing address');
        st.status = ['lỗi khi phục vụ', 'danger'];
      },
    );
    r.step(
      {
        title: isDev ? 'Ở dev: mất 20 phút dò lỗi' : 'Sự cố toàn phần: pod cũ đã bị xoá',
        note: (
          <>
            <p>
              {isDev
                ? 'Ở dev không có khách, nhưng bạn mất 20 phút đọc log mạng trước khi nhận ra .env thiếu một dòng. Cùng lỗi đó lên prod thì đắt hơn nhiều.'
                : 'Rollout đã xong, không còn pod 1.42 nào. 100% đơn hàng lỗi cho tới khi ai đó rollback (helm rollback, khoảng 5–10 phút kể cả lúc tìm ra nguyên nhân). Với 300 đơn/phút là vài nghìn đơn mất.'}
            </p>
            <p>
              Gốc rễ không phải là đặt sai tên biến (ai cũng có lúc gõ sai), mà là app <b>chấp nhận chạy với cấu hình không hợp lệ</b>.
            </p>
          </>
        ),
        code: 'config:@env',
        log: log.warn(isDev ? 'mất 20 phút dò lỗi' : 'error rate 100% trên POST /orders'),
      },
      (st) => {
        ev(st, isDev ? 'dev: dò log 20 phút mới thấy thiếu biến' : 'PagerDuty: error rate 100% POST /orders');
        st.side.lines = [
          ['pod mới 1.43  lỗi 500', 'danger'],
          ['pod cũ 1.42   không còn', 'muted'],
          ['→ cần rollback', 'danger'],
        ];
        st.side.tone = 'danger';
      },
    );
    r.step(
      {
        title: 'Làm lại, có validate: kiểm tra trước khi mở cổng',
        note: (
          <>
            <p>
              Tua lại. Lần này <code>Load()</code> kiểm tra cấu hình hiệu lực <b>ngay sau khi gộp</b>: biến bắt buộc phải có, PORT là số trong
              1..65535, LOG_LEVEL thuộc danh sách cho phép, URL đúng định dạng.
            </p>
            <p>
              Gom <b>mọi</b> lỗi một lần (<code>errors.Join</code>, zod <code>issues</code>) thay vì dừng ở lỗi đầu: thiếu 3 biến thì báo cả 3,
              khỏi phải deploy 3 lần.
            </p>
          </>
        ),
        code: 'config:@validate',
        log: log.warn('validate: thiếu DATABASE_URL'),
      },
      (st) => {
        st.eff = st.eff.map((e, i) => ({ ...e, ok: i === 3 ? '✗ thiếu' : '✓' }));
        st.effHl = [3];
        st.events = [['--:--', 'tua lại: deploy 1.43.0, lần này có validate']];
        st.proc = {
          title: 'orders-api (có validate)',
          sub: 'đang nạp config…',
          tone: 'kernel',
          active: true,
          lines: [['validate: 1 lỗi', 'danger']],
        };
        st.side = {
          title: 'Rolling update',
          sub: 'maxUnavailable 0, maxSurge 1',
          tone: 'kernel',
          active: false,
          lines: [
            ['pod cũ 1.42   Running 3/3', 'ok'],
            ['pod mới 1.43  đang khởi động', 'muted'],
          ],
        };
        st.status = ['đang kiểm tra', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Fail-fast: exit 1 trước khi mở cổng',
        note: (
          <>
            <p>
              Có lỗi thì in thông báo rõ ràng và <code>exit 1</code> ngay, <b>trước</b> khi mở cổng và trước khi nhận request nào. Không thử
              &quot;chạy tạm với giá trị rỗng&quot;.
            </p>
            <p>
              Thời gian từ deploy tới khi biết lỗi: vài giây thay vì đến khi khách đầu tiên đặt hàng. Spring (<code>@Validated</code>) và .NET (
              <code>ValidateOnStart()</code>) làm điều này nếu bạn bật đúng tuỳ chọn.
            </p>
          </>
        ),
        code: 'config:@failfast',
        log: log.warn('config không hợp lệ: thiếu DATABASE_URL; exit status 1'),
      },
      (st) => {
        st.proc.sub = 'Exited (1) sau 0,4 giây';
        st.proc.tone = 'danger';
        st.proc.lines = [
          ['config không hợp lệ:', 'danger'],
          ['  thiếu DATABASE_URL', 'danger'],
          ['chưa mở cổng, 0 request', 'muted'],
        ];
        ev(st, 'orders-api exit 1: thiếu DATABASE_URL');
        st.status = ['dừng ngay', 'danger'];
      },
    );
    r.step(
      {
        title: isDev ? 'Ở dev: lỗi hiện ngay trên terminal' : 'Kubernetes: CrashLoopBackOff, rollout dừng',
        note: (
          <>
            <p>
              {isDev
                ? 'docker compose up in ngay dòng "thiếu DATABASE_URL" rồi container dừng. Bạn sửa .env trong 30 giây.'
                : 'Pod mới chết, kubelet khởi động lại với backoff (10s, 20s, 40s…): CrashLoopBackOff. Pod mới không bao giờ Ready, nên rolling update không xoá pod cũ. 3 pod 1.42 vẫn phục vụ khách bình thường.'}
            </p>
            <p>
              Fail-fast biến một sự cố production thành một deploy bị kẹt: người deploy thấy ngay trong <code>kubectl rollout status</code>{' '}
              hoặc pipeline CD, khách không thấy gì.
            </p>
          </>
        ),
        code: 'config:@failfast',
        log: isDev ? log.os('orders-api exited with code 1') : log.os('Back-off restarting failed container orders-api'),
      },
      (st) => {
        st.side = {
          title: isDev ? 'docker compose' : 'Rolling update',
          sub: isDev ? 'terminal của bạn' : 'maxUnavailable 0, maxSurge 1',
          tone: isDev ? 'dns' : 'kernel',
          active: true,
          lines: isDev
            ? [
                ['orders-api exited with code 1', 'danger'],
                ['postgres, redis: Running', 'ok'],
              ]
            : [
                ['pod cũ 1.42   Running 3/3', 'ok'],
                ['pod mới 1.43  CrashLoopBackOff', 'danger'],
                ['rollout: kẹt, khách không ảnh hưởng', 'ok'],
              ],
        };
        ev(st, isDev ? 'compose: orders-api exited (1)' : 'rollout status: 0 of 1 updated replicas available');
        st.status = ['khách không bị ảnh hưởng', 'ok'];
      },
    );
    r.step(
      {
        title: 'Log nói thiếu gì, không in giá trị',
        note: (
          <>
            <p>
              Thông báo lỗi nêu <b>tên</b> biến và lý do (&quot;thiếu&quot;, &quot;không phải URL&quot;), không bao giờ in giá trị: nếu lỗi là
              &quot;PAYMENT_API_KEY sai định dạng&quot; mà in cả khoá ra thì log vừa thành chỗ rò rỉ secret.
            </p>
            <p>
              Người trực đọc <code>kubectl logs deploy/orders-api --previous</code>, so với <code>kubectl get deploy orders-api -o yaml</code>,
              thấy ngay <code>DB_URL</code> vs <code>DATABASE_URL</code>.
            </p>
          </>
        ),
        code: 'config:@failfast',
        log: log.os('kubectl logs --previous: thiếu DATABASE_URL'),
      },
      (st) => {
        st.hlLayer = ['env'];
        ev(st, 'on-call: so manifest với log, thấy DB_URL ≠ DATABASE_URL');
      },
    );
    r.step(
      {
        title: 'Sửa tên biến, deploy lại: Running',
        note: (
          <>
            <p>Sửa chart về đúng tên, deploy lại. Validate qua, app nạp pool DB, rồi mới mở cổng. Pod mới Ready thì pod cũ mới bị thay.</p>
            <p>
              Thứ tự khởi động an toàn: <b>nạp config → validate → kết nối phụ thuộc → mở cổng → báo ready</b>. Xem thêm bài{' '}
              <a href="#/lesson/topo-sort">sắp xếp topo</a> về thứ tự khởi động.
            </p>
          </>
        ),
        code: 'config:@validate,@mask',
        log: log.ok('rollout 1.43.1 thành công'),
      },
      (st) => {
        layer(st, 'env').lines = [[`DATABASE_URL=${E.db}`, 'app'], ...envLines.slice(1)];
        st.eff = effRows().map((e, i) => (i === 3 ? { ...e, v: E.db, src: '③ env', ok: '✓' } : { ...e, ok: '✓' }));
        st.effHl = [3];
        st.proc = {
          title: 'orders-api 1.43.1',
          sub: `Running · listening :${port}`,
          tone: 'ok',
          active: true,
          lines: [
            ['config hợp lệ (5/5)', 'ok'],
            ['pool DB: 10 kết nối', 'ok'],
          ],
        };
        st.side = {
          title: isDev ? 'docker compose' : 'Rolling update',
          sub: isDev ? 'terminal của bạn' : 'maxUnavailable 0, maxSurge 1',
          tone: 'ok',
          active: false,
          lines: [[isDev ? 'orders-api: Running' : 'pod 1.43.1   Running 3/3', 'ok']],
        };
        ev(st, 'rollout 1.43.1 thành công');
        st.status = ['đang phục vụ', 'ok'];
      },
    );
    r.step(
      {
        title: 'Chặn sớm hơn nữa: kiểm config trong CI',
        note: (
          <>
            <p>
              Thêm lệnh <code>orders-api --check-config</code> (chỉ chạy <code>Load()</code> rồi thoát) vào pipeline, với manifest đã render (
              <code>helm template</code>) cho từng môi trường. Sai tên biến bị bắt ở PR, trước khi tới cluster.
            </p>
            <p>
              Lớp phòng thủ cuối vẫn là fail-fast lúc khởi động: CI không thấy được Secret thật của prod, nhưng app lúc chạy thì thấy.
            </p>
          </>
        ),
        code: 'config:@validate',
      },
      (st) => {
        st.hlLayer = [];
        st.effHl = [];
      },
    );
    r.step({
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Không validate: lỗi cấu hình thành sự cố lúc phục vụ, xa nơi gây ra. Validate + fail-fast: lỗi thành một deploy bị kẹt, rõ ràng, khách
            không bị ảnh hưởng.
          </p>
          <p>
            Thử kịch bản <b>secret bị lộ</b> hoặc <b>xoay khoá</b>, hoặc đổi <b>môi trường</b> sang dev để so cách lỗi hiện ra.
          </p>
        </>
      ),
      code: 'config:@validate,@failfast',
    });
    return r.frames;
  }

  /* ---------- Phần chung (cấu hình hợp lệ) ---------- */
  r.step(
    {
      title: 'Validate: 5/5 hợp lệ',
      note: (
        <>
          <p>
            Ngay sau khi gộp, kiểm tra từng giá trị: có mặt, đúng kiểu (PORT là số 1..65535), đúng tập giá trị (LOG_LEVEL), đúng định dạng
            (URL, khoá bắt đầu bằng <code>sk_</code>). Tất cả qua.
          </p>
          <p>
            Có thể kiểm thêm ràng buộc chéo: ở prod, khoá phải là <code>sk_live_</code>; ở dev/staging phải là <code>sk_test_</code>. Một dòng
            code chặn được chuyện staging gọi Stripe bằng tiền thật.
          </p>
        </>
      ),
      code: 'config:@validate',
      log: log.ok('config ok: 5/5'),
    },
    (st) => {
      st.hlLayer = [];
      validateOk(st);
      st.proc = {
        title: 'orders-api',
        sub: `ENV=${env} · đang khởi động`,
        tone: 'kernel',
        active: true,
        lines: [['config hợp lệ (5/5)', 'ok']],
      };
      st.status = ['config hợp lệ', 'ok'];
    },
  );

  r.step(
    {
      title: 'Log cấu hình, nhưng che secret',
      note: (
        <>
          <p>
            In cấu hình hiệu lực lúc khởi động rất hữu ích khi điều tra sự cố, nhưng phải <b>che</b> secret: mật khẩu trong URL thành{' '}
            <code>***</code>, khoá API chỉ để 4 ký tự cuối (<code>***{E.keyTail}</code>) để còn phân biệt khoá cũ và mới.
          </p>
          <p>
            Log đi khắp nơi: Elasticsearch, Datadog, màn hình của cả team, ticket hỗ trợ. Một dòng log lộ khoá là phải xoay khoá. Trong Java và
            C#, ghi đè <code>toString()</code>; trong Go, cho kiểu Secret một hàm <code>String()</code> trả về <code>***</code>.
          </p>
        </>
      ),
      code: 'config:@mask',
      log: log.app(`config port=${port} db=${E.db} payment_key=***${E.keyTail}`),
    },
    (st) => {
      ev(st, `config port=${port} log=${logLevel} db=${E.db} key=***${E.keyTail}`);
    },
  );

  r.step(
    {
      title: `Kết nối phụ thuộc, mở cổng :${port}`,
      note: (
        <>
          <p>
            Config hợp lệ thì mới mở pool DB, ping Redis, rồi mới <code>listen</code>. Readiness probe chỉ trả 200 khi mọi thứ đã sẵn sàng.
          </p>
          <p>
            Biến môi trường được đọc <b>một lần</b> lúc khởi động. Đổi Secret trên K8s không làm tiến trình đang chạy thấy giá trị mới; phải
            rollout lại (xem <a href="#/lesson/k8s-config-helm">ConfigMap, Secret và Helm</a>).
          </p>
        </>
      ),
      code: 'config:@mask',
      log: log.ok(`listening on :${port}`),
    },
    (st) => {
      st.proc = {
        title: 'orders-api',
        sub: `Running · listening :${port}`,
        tone: 'ok',
        active: false,
        lines: [
          ['config hợp lệ (5/5)', 'ok'],
          ['pool DB: 10 kết nối', 'ok'],
          ['readiness 200', 'ok'],
        ],
      };
      ev(st, `listening on :${port}, ready`);
      st.status = ['đang phục vụ', 'ok'];
    },
  );

  /* ---------- Kịch bản khởi động bình thường ---------- */
  if (scn === 'boot') {
    r.step(
      {
        title: `Secret thật nằm ở đâu: ${E.store}`,
        note: (
          <>
            <p>
              {isDev
                ? 'Ở dev, secret là khoá test trong file .env của riêng bạn, không bao giờ là khoá prod. Mỗi người tự xin khoá test của mình.'
                : `Ở ${env}, nguồn sự thật là AWS Secrets Manager (hoặc Vault, GCP Secret Manager). Có phân quyền IAM, có audit log ai đọc lúc nào, có phiên bản để xoay khoá.`}
            </p>
            <p>
              External Secrets Operator đồng bộ secret vào K8s Secret theo <code>refreshInterval</code>, pod nhận qua env. Không ai copy-paste
              mật khẩu vào Slack hay vào values.yaml.
            </p>
          </>
        ),
        code: 'ops.sh:11',
      },
      (st) => {
        st.side = {
          title: E.store,
          sub: isDev ? 'không commit, chỉ khoá test' : `${env}/orders-api · version 7`,
          tone: 'dns',
          active: true,
          lines: isDev
            ? [
                ['DATABASE_URL=postgres://dev:dev@…', 'dns'],
                [`PAYMENT_API_KEY=${E.key}`, 'dns'],
              ]
            : [
                ['DATABASE_URL  (AWSCURRENT)', 'dns'],
                ['PAYMENT_API_KEY  (AWSCURRENT)', 'dns'],
                ['IAM: chỉ role orders-api đọc', 'muted'],
                ['CloudTrail: ghi mọi lần đọc', 'muted'],
              ],
        };
        st.hlLayer = ['env'];
      },
    );
    r.step(
      {
        title: 'K8s Secret: base64 không phải mã hoá',
        note: (
          <>
            <p>
              <code>kubectl get secret orders-api -o yaml</code> cho thấy <code>data.PAYMENT_API_KEY: c2tfbGl2ZV8…</code>. Trông như mã hoá,
              nhưng chỉ là base64: <code>base64 -d</code> là ra khoá. Ai có quyền <code>get secrets</code> trong namespace là có mọi khoá.
            </p>
            <p>
              Vì vậy: RBAC chặt quyền đọc Secret, bật mã hoá etcd lúc lưu (encryption at rest), và tuyệt đối không commit file Secret YAML vào Git
              (dùng External Secrets hoặc Sealed Secrets/SOPS nếu buộc phải lưu trong Git).
            </p>
          </>
        ),
        code: 'ops.sh:3-4',
        log: log.warn('base64 -d → sk_live_51Hx7Hd2'),
      },
      (st) => {
        st.side = {
          title: 'kubectl get secret -o yaml',
          sub: 'chỉ là base64',
          tone: 'danger',
          active: true,
          lines: [
            ['data:', 'muted'],
            ['  PAYMENT_API_KEY: c2tfbGl2ZV8…', 'danger'],
            ['$ base64 -d → sk_live_51Hx…', 'danger'],
          ],
        };
        st.hlLayer = [];
      },
    );
    r.step(
      {
        title: 'Ai còn đọc được biến môi trường?',
        note: (
          <>
            <p>
              Env của tiến trình nằm ở <code>/proc/&lt;pid&gt;/environ</code> (cùng user hoặc root đọc được), trong{' '}
              <code>docker inspect</code>, và thường bị chép nguyên vào báo cáo crash của Sentry hay trang debug của framework. Endpoint kiểu{' '}
              <code>/debug/env</code> hay <code>/actuator/env</code> mở ra internet là lộ toàn bộ.
            </p>
            <p>
              Khi cần mức an toàn cao hơn, mount secret thành <b>file</b> (<code>/run/secrets/db_password</code>, quyền 0400) hoặc gọi thẳng
              Vault lúc khởi động, thay vì đưa qua env.
            </p>
          </>
        ),
        code: 'ops.sh:2',
      },
      (st) => {
        st.side = {
          title: 'Nơi env bị lộ',
          sub: 'thường gặp trong sự cố thật',
          tone: 'hw',
          active: true,
          lines: [
            ['/proc/1/environ', 'hw'],
            ['docker inspect orders-api', 'hw'],
            ['báo cáo crash (Sentry)', 'hw'],
            ['/actuator/env mở public', 'danger'],
          ],
        };
      },
    );
    r.step(
      {
        title: 'Mỗi môi trường một bộ secret riêng',
        note: (
          <>
            <p>
              dev và staging dùng khoá <code>sk_test_</code> và database riêng; chỉ prod có <code>sk_live_</code>. Không bao giờ copy Secret của
              prod sang staging &quot;cho giống thật&quot;: staging thường có nhiều người truy cập hơn và bảo mật lỏng hơn.
            </p>
            <p>
              Khi lộ một khoá staging, thiệt hại dừng ở staging. Đó là lý do đáng để chịu phiền quản lý ba bộ khoá.
            </p>
          </>
        ),
        code: 'config:@validate',
      },
      (st) => {
        st.side = {
          title: 'Khoá theo môi trường',
          sub: 'tách biệt hoàn toàn',
          tone: 'dns',
          active: false,
          lines: [
            ['dev      sk_test_***4eC3', env === 'dev' ? 'dns' : 'muted'],
            ['staging  sk_test_***9xQa', env === 'staging' ? 'dns' : 'muted'],
            ['prod     sk_live_***7Hd2', env === 'prod' ? 'dns' : 'muted'],
          ],
        };
      },
    );
    r.step(
      {
        title: 'Đổi cấu hình: cần rollout',
        note: (
          <>
            <p>
              Muốn đổi <code>LOG_LEVEL</code> ở {env}: sửa file hoặc env trong manifest, deploy lại. Thay đổi đi qua rolling update và readiness
              như một bản phát hành: nếu giá trị mới sai, validate chặn lại.
            </p>
            <p>
              Thứ cần bật/tắt nhanh lúc đang chạy (bật tính năng cho 5% người dùng) không phải là config mà là{' '}
              <a href="#/lesson/feature-flags">feature flag</a>, đọc từ dịch vụ flag ở mỗi request.
            </p>
          </>
        ),
        code: 'ops.sh:12',
        log: log.os('kubectl rollout restart deploy/orders-api'),
      },
      (st) => {
        st.hlLayer = ['file', 'env'];
      },
    );
    r.step({
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Cấu hình theo lớp (mặc định &lt; file &lt; env &lt; flag), validate và fail-fast lúc khởi động, log có che, secret ở secret manager và
            đi vào tiến trình qua env hoặc file mount.
          </p>
          <p>
            Thử kịch bản <b>thiếu biến</b>, <b>secret bị lộ</b>, <b>xoay khoá</b>, và đổi <b>môi trường</b> để xem giá trị và nguồn thay đổi.
          </p>
        </>
      ),
      code: 'config:@defaults,@validate',
    });
    return r.frames;
  }

  /* ---------- Kịch bản secret bị lộ ---------- */
  if (scn === 'leak') {
    const live = env === 'prod';
    r.step(
      {
        title: 'Commit nhầm file .env',
        note: (
          <>
            <p>
              16:40, Minh debug lỗi thanh toán, copy khoá {live ? 'prod' : env} vào <code>.env</code> để chạy thử, rồi{' '}
              <code>git add -A &amp;&amp; git commit -m &quot;fix payment&quot;</code>. Repo cũ chưa có <code>.env</code> trong{' '}
              <code>.gitignore</code>.
            </p>
            <p>
              Khoá: <code>{E.key}</code>.{' '}
              {live ? 'Đây là khoá live: gọi được API tạo hoàn tiền, đọc dữ liệu khách hàng.' : 'Là khoá test: không có tiền thật, nhưng vẫn phải xử lý như sự cố.'}
            </p>
          </>
        ),
        code: 'ops.sh:7',
        log: log.app('commit a1b9e2c "fix payment" (+.env)'),
      },
      (st) => {
        st.side = {
          title: 'Git: orders-api',
          sub: 'nhánh main',
          tone: 'danger',
          active: true,
          lines: [
            ['a1b9e2c fix payment', 'danger'],
            [`  + .env  PAYMENT_API_KEY=${E.key.slice(0, 8)}…`, 'danger'],
            ['7f0c3d1 add retry to webhook', 'muted'],
          ],
        };
        ev(st, 'git push origin main (a1b9e2c chứa .env)');
        st.status = ['secret nằm trong Git', 'danger'];
      },
    );
    r.step(
      {
        title: 'Đã push: coi như khoá đã lộ',
        note: (
          <>
            <p>
              Repo public: bot quét GitHub tìm khoá trong <b>vài phút</b>. Repo private: vẫn có hàng chục người, mọi bản clone trên laptop, CI
              runner, công cụ bên thứ ba có quyền đọc repo.
            </p>
            <p>
              GitHub secret scanning (và push protection) nhận ra mẫu khoá của nhiều nhà cung cấp và cảnh báo; Stripe, AWS còn tự thu hồi khoá bị
              lộ public. Đừng chờ tới lúc đó.
            </p>
          </>
        ),
        code: 'ops.sh:8',
        log: log.warn('secret scanning: Stripe API key detected in a1b9e2c'),
      },
      (st) => {
        ev(st, 'GitHub secret scanning: Stripe key trong a1b9e2c');
      },
    );
    r.step(
      {
        title: 'Sửa sai: git rm .env rồi commit',
        note: (
          <>
            <p>
              Phản xạ đầu tiên: <code>git rm --cached .env</code>, commit &quot;remove env&quot;. File biến mất khỏi cây thư mục, nhưng commit{' '}
              <code>a1b9e2c</code> vẫn còn trong lịch sử.
            </p>
            <p>
              Ai cũng tự kiểm được: <code>git log -p --all -- .env | grep sk_</code> vẫn ra khoá. Commit mới chỉ thêm một lớp lên trên, không xoá
              lớp cũ.
            </p>
          </>
        ),
        code: 'ops.sh:7',
        log: log.warn("git log -p | grep sk_ → vẫn thấy khoá"),
      },
      (st) => {
        st.side.lines = [
          ['c4d7f10 remove env', 'muted'],
          ['a1b9e2c fix payment', 'danger'],
          [`  + .env  PAYMENT_API_KEY=${E.key.slice(0, 8)}…`, 'danger'],
          ['→ vẫn còn trong lịch sử', 'danger'],
        ];
        ev(st, 'commit c4d7f10 remove env (khoá vẫn trong a1b9e2c)');
      },
    );
    r.step(
      {
        title: 'Viết lại lịch sử cũng không đủ',
        note: (
          <>
            <p>
              <code>git filter-repo</code> + force push xoá được commit khỏi remote, nhưng không xoá được: bản clone của 12 đồng nghiệp, fork, cache
              của CI, các ref của pull request trên GitHub, và kẻ đã kịp đọc.
            </p>
            <p>
              Nguyên tắc: <b>secret đã ra khỏi máy bạn thì coi như đã lộ</b>. Thứ duy nhất làm khoá vô dụng là <b>xoay khoá</b> ở nhà cung
              cấp.
            </p>
          </>
        ),
        code: 'ops.sh:7-8',
      },
      (st) => {
        st.side.lines = [
          ['remote: đã viết lại lịch sử', 'muted'],
          ['12 bản clone trên laptop', 'danger'],
          ['fork, cache CI, ref PR', 'danger'],
          ['→ vẫn phải xoay khoá', 'danger'],
        ];
      },
    );
    r.step(
      {
        title: 'Xoay khoá: tạo khoá mới, khoá cũ hết hạn sau 1 giờ',
        note: (
          <>
            <p>
              Trên dashboard Stripe chọn <b>Roll key</b>: có khoá mới ngay, khoá cũ vẫn chạy thêm một khoảng bạn chọn (ở đây 1 giờ). Trong 1 giờ
              đó <b>cả hai khoá đều hợp lệ</b>, đủ để đưa khoá mới vào production mà không làm hỏng thanh toán.
            </p>
            <p>
              {live
                ? 'Nếu có dấu hiệu kẻ xấu đang dùng khoá, chọn hết hạn ngay: chấp nhận vài phút lỗi thanh toán còn hơn mất tiền.'
                : 'Với khoá test, chọn hết hạn ngay cũng được: chỉ ảnh hưởng môi trường thử.'}
            </p>
          </>
        ),
        code: 'ops.sh:11',
        log: log.app('stripe: roll key, old key expires in 1h'),
      },
      (st) => {
        st.side = {
          title: 'Stripe API keys',
          sub: 'đang có 2 khoá hợp lệ',
          tone: 'dns',
          active: true,
          lines: [
            [`cũ  ${E.key}  hết hạn 17:45`, 'hw'],
            [`mới ${E.key.slice(0, 8)}***Q81z  active`, 'ok'],
          ],
        };
        ev(st, 'roll key: khoá cũ hết hạn sau 1 giờ');
        st.status = ['đang xoay khoá', 'hw'];
      },
    );
    r.step(
      {
        title: `Đưa khoá mới vào ${E.store}, rollout`,
        note: (
          <>
            <p>
              {isDev
                ? 'Ở dev: sửa .env của bạn, restart container.'
                : 'Ghi version mới vào Secrets Manager, chờ External Secrets đồng bộ (hoặc ép đồng bộ), rồi rolling restart để pod đọc env mới.'}{' '}
              Dòng log khởi động <code>payment_key=***Q81z</code> cho biết pod nào đã dùng khoá mới: lợi ích của việc để lại 4 ký tự cuối.
            </p>
            <p>Không sửa tay env trong Deployment: lần deploy sau sẽ ghi đè lại khoá cũ.</p>
          </>
        ),
        code: 'ops.sh:11-12',
        log: log.ok('rollout: 3/3 pod payment_key=***Q81z'),
      },
      (st) => {
        layer(st, 'env').lines = [[`DATABASE_URL=${E.db}`, 'app'], [`PAYMENT_API_KEY=${E.key.slice(0, 8)}***Q81z`, 'ok'], ...envLines.slice(2)];
        st.eff = st.eff.map((e) => (e.k === 'PAYMENT_API_KEY' ? { ...e, v: `${E.key.slice(0, 8)}***Q81z` } : e));
        st.effHl = [4];
        st.hlLayer = ['env'];
        st.proc.lines = [
          ['config hợp lệ (5/5)', 'ok'],
          ['payment_key=***Q81z', 'ok'],
          ['rollout 3/3', 'ok'],
        ];
        ev(st, 'rollout xong: 3/3 pod payment_key=***Q81z');
      },
    );
    r.step(
      {
        title: 'Khoá cũ hết hạn, kiểm tra ai đã dùng nó',
        note: (
          <>
            <p>
              17:45 khoá cũ chết. Mở log request của nhà cung cấp, lọc theo khoá cũ từ 16:40: có request nào từ IP lạ không, có lệnh hoàn tiền
              hay đọc dữ liệu khách nào không phải của mình không. Có thì đây là sự cố bảo mật, cần báo cáo theo quy trình.
            </p>
            <p>Ghi lại dòng thời gian (commit lúc nào, phát hiện lúc nào, xoay xong lúc nào) để viết postmortem.</p>
          </>
        ),
        code: 'ops.sh:12',
        log: log.ok('khoá cũ: 0 request lạ'),
      },
      (st) => {
        st.side.lines = [
          [`cũ  ${E.key}  đã hết hạn`, 'muted'],
          [`mới ${E.key.slice(0, 8)}***Q81z  active`, 'ok'],
          ['log khoá cũ: 0 IP lạ', 'ok'],
        ];
        st.effHl = [];
        clock = 17 * 60 + 45;
        ev(st, 'khoá cũ hết hạn; audit: không có request lạ');
        st.status = ['đã xoay khoá', 'ok'];
      },
    );
    r.step(
      {
        title: 'Chặn tái diễn: chặn ở máy, ở CI, ở GitHub',
        note: (
          <>
            <p>
              Thêm <code>.env</code> vào <code>.gitignore</code>, commit <code>.env.example</code> chỉ có tên biến. Chạy gitleaks ở pre-commit và
              trong CI (quét cả lịch sử bằng <code>--log-opts=&quot;--all&quot;</code>), bật GitHub push protection để push có khoá bị từ chối.
            </p>
            <p>Khi đã xoay xong, mới dọn lịch sử bằng filter-repo nếu muốn: việc đó để sạch, không phải để an toàn.</p>
          </>
        ),
        code: 'ops.sh:8',
        log: log.ok('gitleaks: no leaks found'),
      },
      (st) => {
        st.side = {
          title: 'Phòng ngừa',
          sub: 'nhiều lớp',
          tone: 'ok',
          active: false,
          lines: [
            ['.gitignore: .env', 'ok'],
            ['pre-commit: gitleaks protect', 'ok'],
            ['CI: gitleaks detect --all', 'ok'],
            ['GitHub push protection: bật', 'ok'],
          ],
        };
      },
    );
    r.step({
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Secret lọt vào Git: xoá file hay viết lại lịch sử không đủ. Việc đúng theo thứ tự: tạo khoá mới (khoá cũ còn sống ngắn hạn), đưa khoá
            mới vào secret manager, rollout, cho khoá cũ hết hạn, kiểm tra log lạm dụng, rồi chặn tái diễn.
          </p>
          <p>
            Thử kịch bản <b>xoay khoá</b> để xem cùng ý tưởng &quot;hai khoá cùng sống&quot; áp dụng cho mật khẩu database.
          </p>
        </>
      ),
      code: 'ops.sh:7-12',
    });
    return r.frames;
  }

  /* ---------- Kịch bản xoay khoá DB ---------- */
  const host = env === 'prod' ? 'pg-prod' : env === 'staging' ? 'pg-stg' : 'localhost';
  const dbFor = (user: string) => `postgres://${user}:***@${host}/orders`;
  r.step(
    {
      title: 'Tới hạn xoay mật khẩu database (90 ngày)',
      note: (
        <>
          <p>
            Chính sách bảo mật: mật khẩu DB của ứng dụng đổi mỗi 90 ngày, và đổi ngay khi có người rời team. 3 pod <code>orders-api</code> đang giữ
            30 kết nối bằng role <code>app_blue</code>.
          </p>
          <p>
            Ta chuẩn bị sẵn <b>hai role</b> có cùng quyền: <code>app_blue</code> (đang dùng) và <code>app_green</code> (đang NOLOGIN).
            {isDev ? ' Ở dev thường không cần xoay; mô phỏng vẫn chạy để luyện quy trình.' : ''}
          </p>
        </>
      ),
      code: 'ops.sh:14',
    },
    (st) => {
      st.side = {
        title: `Postgres ${host}`,
        sub: 'hai role, cùng quyền app_rw',
        tone: 'dns',
        active: true,
        lines: [
          ['app_blue   LOGIN    30 kết nối', 'ok'],
          ['app_green  NOLOGIN   0 kết nối', 'muted'],
        ],
      };
      st.proc = {
        title: 'orders-api × 3 pod',
        sub: 'Running',
        tone: 'ok',
        active: false,
        lines: [
          ['pod-a  app_blue', 'ok'],
          ['pod-b  app_blue', 'ok'],
          ['pod-c  app_blue', 'ok'],
        ],
      };
    },
  );
  r.step(
    {
      title: 'Cách sai: đổi mật khẩu app_blue tại chỗ',
      note: (
        <>
          <p>
            Nếu chạy <code>ALTER ROLE app_blue PASSWORD &apos;mới&apos;</code> trước: kết nối đang mở vẫn sống (Postgres chỉ kiểm mật khẩu lúc
            đăng nhập), nên lúc đầu không ai thấy gì. Rồi pool đóng kết nối cũ sau 30 phút, HPA thêm pod lúc cao điểm, một pod restart… mọi kết
            nối mới đều <code>password authentication failed</code>.
          </p>
          <p>
            Ngược lại, cập nhật secret trước rồi mới đổi DB thì pod mới khởi động sẽ đăng nhập bằng mật khẩu DB chưa nhận. Đổi một khoá duy nhất
            luôn có một khoảng hở: không có thứ tự nào đúng.
          </p>
        </>
      ),
      code: 'ops.sh:15',
      log: log.warn('FATAL: password authentication failed for user "app_blue"'),
    },
    (st) => {
      st.proc.lines = [
        ['pod-a  app_blue (kết nối cũ)', 'ok'],
        ['pod-b  app_blue (kết nối cũ)', 'ok'],
        ['pod-d  mới: auth failed', 'danger'],
      ];
      ev(st, '(nếu làm sai) pod-d: password authentication failed');
      st.status = ['ví dụ cách sai', 'danger'];
    },
  );
  r.step(
    {
      title: 'Bước 1: bật app_green với mật khẩu mới',
      note: (
        <>
          <p>
            Đặt mật khẩu mới cho role <b>đang không dùng</b> và cho phép đăng nhập. <code>app_blue</code> không bị đụng tới, mọi pod vẫn chạy
            bình thường. Từ lúc này có <b>hai thông tin đăng nhập cùng hợp lệ</b>.
          </p>
          <p>
            Dùng <code>\password</code> trong psql để mật khẩu không nằm trong lịch sử shell hay log câu lệnh của Postgres.
          </p>
        </>
      ),
      code: 'ops.sh:15-16',
      log: log.os('ALTER ROLE app_green LOGIN'),
    },
    (st) => {
      st.proc.lines = [
        ['pod-a  app_blue', 'ok'],
        ['pod-b  app_blue', 'ok'],
        ['pod-c  app_blue', 'ok'],
      ];
      st.side.lines = [
        ['app_blue   LOGIN    30 kết nối', 'ok'],
        ['app_green  LOGIN     0 kết nối', 'dns'],
        ['→ 2 khoá cùng hợp lệ', 'dns'],
      ];
      ev(st, 'app_green: mật khẩu mới, LOGIN');
      st.status = ['đang xoay khoá', 'hw'];
    },
  );
  r.step(
    {
      title: `Bước 2: ghi secret version mới vào ${E.store}`,
      note: (
        <>
          <p>
            Version 8 của secret chứa <code>{dbFor('app_green')}</code>. Secrets Manager giữ version 7 với nhãn AWSPREVIOUS để quay lui. Chưa
            pod nào đọc version mới: env chỉ đọc lúc khởi động.
          </p>
          <p>AWS Secrets Manager có sẵn hàm xoay tự động theo đúng chiến lược &quot;luân phiên hai user&quot; này cho RDS.</p>
        </>
      ),
      code: 'ops.sh:11',
      log: log.app('secret prod/orders-api: v8 AWSCURRENT, v7 AWSPREVIOUS'),
    },
    (st) => {
      layer(st, 'env').lines = [[`DATABASE_URL=${dbFor('app_green')}`, 'dns'], ...envLines.slice(1)];
      st.hlLayer = ['env'];
      ev(st, 'secret v8 (app_green) AWSCURRENT, v7 AWSPREVIOUS');
    },
  );
  r.step(
    {
      title: 'Bước 3: rolling restart, pod lần lượt đổi user',
      note: (
        <>
          <p>
            <code>kubectl rollout restart</code>: pod mới đọc secret v8 và đăng nhập bằng <code>app_green</code>, pod cũ vẫn dùng{' '}
            <code>app_blue</code>. Trong lúc chuyển, hai loại pod cùng phục vụ và <b>cả hai đều kết nối được</b>: không request nào lỗi.
          </p>
          <p>Đây là ý tưởng cốt lõi của xoay khoá không downtime: có một giai đoạn hệ thống chấp nhận cả khoá cũ lẫn khoá mới.</p>
        </>
      ),
      code: 'ops.sh:12',
      log: log.os('pod-a2 started (app_green), pod-a terminated'),
    },
    (st) => {
      st.eff = st.eff.map((e) => (e.k === 'DATABASE_URL' ? { ...e, v: dbFor('app_green') } : e));
      st.effHl = [3];
      st.proc.lines = [
        ['pod-a2 app_green (mới)', 'dns'],
        ['pod-b  app_blue', 'ok'],
        ['pod-c  app_blue', 'ok'],
      ];
      st.side.lines = [
        ['app_blue   LOGIN    20 kết nối', 'ok'],
        ['app_green  LOGIN    10 kết nối', 'dns'],
      ];
      ev(st, 'rollout 1/3: pod-a2 dùng app_green');
    },
  );
  r.step(
    {
      title: 'Cả 3 pod dùng app_green',
      note: (
        <>
          <p>
            Rollout xong. Log khởi động của mỗi pod in <code>db=postgres://app_green:***@…</code>, nên kiểm bằng mắt được pod nào đang dùng
            user nào mà không lộ mật khẩu.
          </p>
          <p>Chưa vội khoá app_blue: còn job cron, worker, công cụ BI có thể vẫn đang dùng nó.</p>
        </>
      ),
      code: 'ops.sh:12',
      log: log.ok('rollout 3/3 app_green'),
    },
    (st) => {
      st.proc.lines = [
        ['pod-a2 app_green', 'dns'],
        ['pod-b2 app_green', 'dns'],
        ['pod-c2 app_green', 'dns'],
      ];
      st.side.lines = [
        ['app_blue   LOGIN     2 kết nối', 'hw'],
        ['app_green  LOGIN    30 kết nối', 'dns'],
      ];
      ev(st, 'rollout 3/3 xong; app_blue còn 2 kết nối');
    },
  );
  r.step(
    {
      title: 'Kiểm tra: ai còn dùng app_blue?',
      note: (
        <>
          <p>
            Truy vấn <code>pg_stat_activity</code> nhóm theo <code>usename</code>: còn 2 kết nối <code>app_blue</code>, từ{' '}
            <code>report-cron</code>, một job quên chưa chuyển sang đọc secret manager. Sửa nó trước, nếu không bước tiếp theo sẽ làm job này chết
            lúc 3 giờ sáng.
          </p>
          <p>Chỉ khi số kết nối app_blue về 0 (và giữ 0 trong một chu kỳ job dài nhất) mới đi tiếp.</p>
        </>
      ),
      code: 'ops.sh:17',
      log: log.warn('app_blue: 2 kết nối (report-cron)'),
    },
    (st) => {
      st.side.lines = [
        ['app_blue    0 kết nối (đã sửa cron)', 'ok'],
        ['app_green  32 kết nối', 'dns'],
      ];
      ev(st, 'report-cron chuyển sang secret v8; app_blue: 0 kết nối');
    },
  );
  r.step(
    {
      title: 'Bước 4: khoá app_blue',
      note: (
        <>
          <p>
            <code>ALTER ROLE app_blue NOLOGIN</code>. Mật khẩu cũ giờ vô dụng, dù ai đó còn giữ nó trong file cũ hay log cũ. Nếu có gì hỏng, quay
            lui chỉ cần bật lại LOGIN.
          </p>
          <p>Lần xoay sau đổi vai: đặt mật khẩu mới cho app_blue, chuyển pod sang app_blue, rồi khoá app_green.</p>
        </>
      ),
      code: 'ops.sh:18',
      log: log.ok('ALTER ROLE app_blue NOLOGIN'),
    },
    (st) => {
      st.side.lines = [
        ['app_blue   NOLOGIN   0 kết nối', 'muted'],
        ['app_green  LOGIN    32 kết nối', 'ok'],
        ['lần sau: đổi vai blue ↔ green', 'dns'],
      ];
      st.effHl = [];
      st.hlLayer = [];
      ev(st, 'app_blue NOLOGIN; xoay khoá xong, 0 lỗi');
      st.status = ['xoay xong, 0 downtime', 'ok'];
    },
  );
  r.step(
    {
      title: 'Tự động hoá và cảnh báo',
      note: (
        <>
          <p>
            Làm tay thì dễ quên bước. Tự động hoá bằng hàm xoay của Secrets Manager hoặc Vault database secrets engine (Vault cấp hẳn user tạm có
            TTL 1 giờ cho từng pod, không cần xoay).
          </p>
          <p>
            Đặt cảnh báo cho lỗi <code>password authentication failed</code> trong log Postgres: đó là tín hiệu sớm nhất của một lần xoay khoá
            sai hoặc một client bị bỏ quên.
          </p>
        </>
      ),
      code: 'ops.sh:14-18',
    },
    (st) => {
      st.status = ['đang phục vụ', 'ok'];
    },
  );
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Xoay khoá không downtime = có một giai đoạn <b>hai khoá cùng hợp lệ</b>: bật khoá mới, chuyển client sang, kiểm không còn ai dùng khoá
          cũ, rồi mới tắt khoá cũ. Cùng ý tưởng cho khoá API (roll key có hạn), khoá ký JWT (nhiều <code>kid</code> trong JWKS) và chứng chỉ TLS.
        </p>
        <p>
          Thử kịch bản <b>secret bị lộ</b> hoặc <b>thiếu biến</b>, hoặc đổi môi trường.
        </p>
      </>
    ),
    code: 'ops.sh:14-18',
  });
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LAYER_TONE: Record<LayerId, Tone> = { flag: 'net', env: 'app', file: 'kernel', def: 'muted' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const env = ['dev', 'staging', 'prod'].includes(String(inputs.env)) ? String(inputs.env) : 'prod';
  const LX = 16;
  const LW = 350;
  return (
    <Stage label="Cấu hình và secret của một service">
      <Label x={20} y={26} size={17} weight={700}>
        orders-api · ENV={env}
      </Label>
      <Label x={940} y={26} size={15} weight={700} anchor="end" tone={s.status[1]}>
        {s.status[0]}
      </Label>

      {s.layers.map((l, i) => {
        const y = 38 + i * 90;
        const on = s.hlLayer.includes(l.id);
        return (
          <g key={l.id}>
            <Box x={LX} y={y} w={LW} h={84} title={l.title} tone={l.lines.length ? LAYER_TONE[l.id] : 'muted'} active={on} dashed={!l.lines.length} dim={!l.lines.length}>
              {l.lines.length === 0 && (
                <Label x={12} y={50} size={12} tone="muted">
                  (chưa nạp)
                </Label>
              )}
              {l.lines.map(([t, tone], j) => (
                <Label key={j} x={12} y={42 + j * 16} size={10} mono tone={tone}>
                  {t}
                </Label>
              ))}
            </Box>
            {on && s.eff.length > 0 && <Wire from={[LX + LW, y + 42]} to={[376, 120]} tone={LAYER_TONE[l.id]} active arrow="end" />}
          </g>
        );
      })}
      <Label x={LX + LW - 4} y={33} size={12} anchor="end" tone="muted">
        ưu tiên cao ↑
      </Label>

      <Html x={378} y={38} w={566} h={180}>
        <MiniTable
          title="Cấu hình hiệu lực (đã che secret)"
          tone="app"
          head={['key', 'giá trị', 'nguồn', '']}
          rows={s.eff.map((e) => [e.k, e.v, e.src, e.ok])}
          highlight={s.effHl}
          empty="(chưa gộp)"
        />
      </Html>

      <Box x={378} y={226} w={276} h={168} title={s.proc.title} sub={s.proc.sub} tone={s.proc.tone} active={s.proc.active}>
        {s.proc.lines.map(([t, tone], i) => (
          <Label key={i} x={12} y={62 + i * 20} size={11} mono tone={tone}>
            {t}
          </Label>
        ))}
      </Box>
      <Box x={668} y={226} w={276} h={168} title={s.side.title} sub={s.side.sub} tone={s.side.tone} active={s.side.active}>
        {s.side.lines.map(([t, tone], i) => (
          <Label key={i} x={12} y={62 + i * 20} size={11} mono tone={tone}>
            {t}
          </Label>
        ))}
      </Box>

      <Html x={16} y={402} w={928} h={134}>
        <MiniTable
          title="Sự kiện"
          tone="muted"
          head={['giờ', 'chuyện gì xảy ra']}
          rows={s.events.map(([t, x]) => [t, x])}
          highlight={s.events.length ? [s.events.length - 1] : []}
          empty="(chưa có)"
        />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần tách cấu hình khỏi code?</h2>
      <p>
        Một service thật chạy ít nhất ba nơi: laptop, staging, production. Code và image phải giống hệt nhau ở cả ba để thứ bạn test chính là
        thứ chạy thật. Những gì khác nhau (địa chỉ DB, mức log, khoá API) là <b>cấu hình</b>, đưa vào lúc chạy. Một phần cấu hình là{' '}
        <b>secret</b>: lộ ra là mất tiền hoặc mất dữ liệu, nên cần quy trình riêng.
      </p>
      <h2>Thứ tự ưu tiên</h2>
      <table>
        <thead>
          <tr>
            <th>Lớp</th>
            <th>Chứa gì</th>
            <th>Ở đâu</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>① Mặc định trong code</td>
            <td>Giá trị an toàn cho mọi nơi: PORT=8080, timeout</td>
            <td>Code</td>
          </tr>
          <tr>
            <td>② File theo môi trường</td>
            <td>Không bí mật: mức log, URL Redis, kích thước pool</td>
            <td>Git, review qua PR</td>
          </tr>
          <tr>
            <td>③ Biến môi trường</td>
            <td>Secret và giá trị riêng của từng lần triển khai</td>
            <td>K8s Secret, .env (gitignore), secret manager</td>
          </tr>
          <tr>
            <td>④ Flag</td>
            <td>Ghi đè tạm lúc chạy tay, debug</td>
            <td>Dòng lệnh</td>
          </tr>
        </tbody>
      </table>
      <p>
        Spring Boot (<code>@ConfigurationProperties</code>) và ASP.NET Core (<code>IConfiguration</code>) có sẵn chuỗi này. Với Go, Node, Rust,
        bạn tự ghép hoặc dùng thư viện (viper, zod + dotenv, config/figment).
      </p>
      <h2>Cách hoạt động: nạp, kiểm, fail-fast</h2>
      <ol>
        <li>Gộp các lớp thành một struct có kiểu, không rải <code>os.Getenv</code> khắp code.</li>
        <li>Validate: bắt buộc, kiểu, khoảng giá trị, định dạng, ràng buộc chéo (prod phải dùng sk_live_).</li>
        <li>Có lỗi: in tên biến và lý do (không in giá trị), exit 1 trước khi mở cổng.</li>
        <li>Log cấu hình đã che, rồi kết nối phụ thuộc, rồi mới mở cổng và báo ready.</li>
      </ol>
      <h2>Secret manager</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Ưu</th>
            <th>Lưu ý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>K8s Secret</td>
            <td>Có sẵn, gắn vào pod dễ</td>
            <td>Chỉ là base64; cần RBAC và mã hoá etcd</td>
          </tr>
          <tr>
            <td>AWS Secrets Manager / GCP Secret Manager</td>
            <td>IAM, audit log, phiên bản, xoay tự động</td>
            <td>Tốn phí theo secret và số lần gọi; cần External Secrets hoặc SDK</td>
          </tr>
          <tr>
            <td>HashiCorp Vault</td>
            <td>Secret động (user DB tạm có TTL), nhiều backend</td>
            <td>Phải tự vận hành một hệ thống quan trọng</td>
          </tr>
          <tr>
            <td>SOPS / Sealed Secrets</td>
            <td>Lưu bản mã hoá trong Git (GitOps)</td>
            <td>Quản lý khoá giải mã cẩn thận</td>
          </tr>
        </tbody>
      </table>
      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>Để mặc định cho biến bắt buộc (<code>DATABASE_URL=localhost</code>): prod âm thầm kết nối sai chỗ thay vì báo lỗi.</li>
        <li>Đọc config &quot;lười&quot;, lỗi chỉ hiện ở request đầu tiên chạm tới nó.</li>
        <li>Nghĩ base64 trong K8s Secret là mã hoá.</li>
        <li>Lỡ commit secret rồi chỉ xoá file hoặc viết lại lịch sử, không xoay khoá.</li>
        <li>In cả object config hoặc cả request header vào log; dump env vào báo cáo lỗi.</li>
        <li>Xoay khoá bằng cách đổi thẳng mật khẩu đang dùng: kết nối mới lỗi cho tới khi mọi pod restart.</li>
        <li>Dùng chung khoá giữa staging và prod.</li>
        <li>Truyền secret qua flag dòng lệnh: hiện trong <code>ps aux</code>.</li>
      </ul>
      <h2>Lệnh tự kiểm chứng</h2>
      <pre>
        <code>{`env | sort                                  # env của shell hiện tại
cat /proc/<pid>/environ | tr '\\0' '\\n'       # env của một tiến trình (cần quyền)
docker inspect orders-api --format '{{json .Config.Env}}'
kubectl get secret orders-api -o yaml       # base64, không phải mã hoá
kubectl logs deploy/orders-api --previous   # vì sao pod CrashLoopBackOff
git log -p --all | grep -nE 'sk_live_|AKIA[0-9A-Z]{16}|BEGIN RSA'
gitleaks detect --source . --log-opts="--all"
psql -c "SELECT usename, count(*) FROM pg_stat_activity GROUP BY 1"`}</code>
      </pre>
      <h2>Liên hệ</h2>
      <ul>
        <li>
          <a href="#/lesson/docker-compose">Docker Compose</a>: <code>env_file: .env</code> cho dev, đừng commit file đó.
        </li>
        <li>
          <a href="#/lesson/k8s-config-helm">ConfigMap, Secret và Helm</a>: đưa config vào pod, rollout khi đổi.
        </li>
        <li>
          <a href="#/lesson/cicd-deploy">CI/CD</a>: secret của pipeline (GitHub Actions secrets, OIDC thay cho khoá dài hạn), gitleaks trong CI.
        </li>
        <li>
          <a href="#/lesson/git-basics">Git</a>: vì sao lịch sử giữ mọi thứ; <a href="#/lesson/crypto-basics">mật mã cơ bản</a>: mã hoá khác
          mã hoá base64 thế nào.
        </li>
        <li>
          <a href="#/lesson/feature-flags">Feature flag</a>: thứ cần đổi lúc đang chạy, khác với config đọc lúc khởi động.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'config-secrets',
  section: 'eng',
  order: 857,
  level: 'Junior',
  title: 'Cấu hình & secret',
  short: 'Env, vault, xoay vòng khoá',
  summary:
    'Một code chạy nhiều môi trường: cấu hình qua biến môi trường, kiểm tra khi khởi động, quản lý secret và xoay vòng khoá không downtime.',
  code: [
    { name: 'config', lang: 'go', source: '', variants: CONFIG, caption: 'Nạp cấu hình theo lớp, validate, fail-fast, log đã che' },
    { name: 'ops.sh', lang: 'shell', source: OPS, caption: 'Lệnh vận hành: kiểm tra, phát hiện lộ, xoay khoá' },
  ],
  inputs: [
    {
      key: 'env',
      label: 'Môi trường',
      type: 'select',
      options: [
        { value: 'dev', label: 'dev (laptop, docker compose)' },
        { value: 'staging', label: 'staging (K8s)' },
        { value: 'prod', label: 'prod (K8s, tiền thật)' },
      ],
    },
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'boot', label: 'Khởi động bình thường' },
        { value: 'missing', label: 'Thiếu biến DATABASE_URL' },
        { value: 'leak', label: 'Secret lỡ commit vào Git' },
        { value: 'rotate', label: 'Xoay mật khẩu DB không downtime' },
      ],
    },
  ],
  defaults: { env: 'prod', scenario: 'boot' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'Flag' },
    { tone: 'app', label: 'Biến môi trường / đang dùng' },
    { tone: 'kernel', label: 'File cấu hình' },
    { tone: 'dns', label: 'Secret manager / khoá mới' },
    { tone: 'danger', label: 'Lỗi / bị lộ' },
  ],
};

export default lesson;
