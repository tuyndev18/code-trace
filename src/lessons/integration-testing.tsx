import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Iso = 'shared' | 'rollback' | 'truncate' | 'perworker';
type StageSt = 'wait' | 'run' | 'ok' | 'fail';
type TestSt = 'wait' | 'run' | 'pass' | 'fail' | 'flaky';

interface Row {
  name: string;
  st: TestSt;
  info: string;
}

interface S {
  stages: { st: StageSt; sub: string }[];
  dbKind: 'memory' | 'postgres';
  dbView: 'off' | 'boot' | 'schema' | 'diff' | 'iso';
  diffHl: number;
  isoRows: { db: string; email: string; by: string; state: string; tone?: Tone }[];
  workers: { id: string; text: string; st: TestSt }[];
  tableTitle: string;
  tests: Row[];
  prod: boolean;
  pkt: { text: string; tone: Tone } | null;
  clock: number;
  status: string;
  statusTone: Tone;
}

const STAGES = ['checkout', 'khởi động DB', 'migration', 'seed', 'chạy test', 'dọn dẹp'];

const DIFF = [
  { k: "LIKE '%iphone%'", mem: 'khớp "iPhone 15"', pg: 'KHÔNG khớp "iPhone 15"' },
  { k: 'email trùng', mem: '"UNIQUE constraint failed"', pg: 'SQLSTATE 23505' },
  { k: 'created_at', mem: 'TEXT, giờ VN nguyên văn', pg: 'timestamptz, session UTC' },
  { k: '2 tx cùng lúc', mem: '1 kết nối → tuần tự', pg: '2 kết nối → song song' },
];

const BUGS = [
  {
    name: 'search("iphone") tìm thấy "iPhone 15"',
    mem: '1 kết quả',
    pg: '0 kết quả',
    prod: 'Gõ "iphone" vào ô tìm kiếm: 0 sản phẩm. Khách tưởng hết hàng.',
  },
  {
    name: 'đăng ký email trùng → 409 Conflict',
    mem: '409',
    pg: '500 (23505 không được bắt)',
    prod: 'Đăng ký trùng email trả 500, Sentry báo 300 lỗi/ngày.',
  },
  {
    name: 'doanh thu ngày 01/12 gồm đơn lúc 00:30',
    mem: '1 đơn',
    pg: '0 đơn (rơi sang 30/11)',
    prod: 'Báo cáo doanh thu lệch ngày: đơn 00:00–06:59 tính vào hôm trước.',
  },
  {
    name: '2 người cùng mua món cuối cùng',
    mem: 'bán 1, từ chối 1',
    pg: 'bán 2, stock = −1',
    prod: 'Flash sale: bán quá số lượng 37 đơn, phải gọi điện xin lỗi khách.',
  },
];

/* ---------------- Code ---------------- */

const TEST: CodeFile['variants'] = {
  go: {
    file: 'product_repo_test.go',
    source: `// product_repo_test.go (go test + testcontainers-go + pgx)
var pool *pgxpool.Pool

func TestMain(m *testing.M) { // một container cho cả package, không phải mỗi test
	ctx := context.Background()
	pg, err := postgres.Run(ctx, "postgres:16-alpine", «container»
		postgres.WithDatabase("shop"), postgres.BasicWaitStrategies()) «container»
	if err != nil { log.Fatal(err) }
	dsn, _ := pg.ConnectionString(ctx, "sslmode=disable") // cổng ngẫu nhiên trên host «conn»
	runMigrations(dsn) // golang-migrate: đúng các file migration của production «migrate»
	pool, _ = pgxpool.New(ctx, dsn) «conn»
	code := m.Run()
	_ = pg.Terminate(ctx) // Ryuk cũng dọn nếu tiến trình test chết giữa chừng «cleanup»
	os.Exit(code)
}

func TestSearchProducts(t *testing.T) { «test»
	ctx := context.Background()
	tx, _ := pool.Begin(ctx) // cô lập: mỗi test một transaction… «isolate»
	t.Cleanup(func() { _ = tx.Rollback(ctx) }) // …và rollback khi xong «isolate»
	_, _ = tx.Exec(ctx, \`INSERT INTO products(name, stock) VALUES ('iPhone 15', 1)\`) «seed»
	got, err := NewProductRepo(tx).Search(ctx, "iphone") «act»
	require.NoError(t, err) «assert»
	require.Len(t, got, 1) «assert»
}
`,
  },
  node: {
    file: 'productRepo.it.test.ts',
    source: `// productRepo.it.test.ts (Vitest + @testcontainers/postgresql + pg)
let container: StartedPostgreSqlContainer;
let pool: Pool;

beforeAll(async () => { // một container cho cả file test, không phải mỗi test
  container = await new PostgreSqlContainer('postgres:16-alpine').start(); «container»
  pool = new Pool({ connectionString: container.getConnectionUri() }); // cổng ngẫu nhiên «conn»
  await runMigrations(pool); // node-pg-migrate: đúng các file migration của production «migrate»
}, 60_000);
afterAll(async () => { await pool.end(); await container.stop(); }); «cleanup»

let client: PoolClient;
beforeEach(async () => { client = await pool.connect(); await client.query('BEGIN'); }); // mỗi test một tx… «isolate»
afterEach(async () => { await client.query('ROLLBACK'); client.release(); }); // …và rollback «isolate»

it('tìm sản phẩm không phân biệt hoa thường', async () => { «test»
  await client.query("INSERT INTO products(name, stock) VALUES ('iPhone 15', 1)"); «seed»
  const got = await new ProductRepo(client).search('iphone'); «act»
  expect(got).toHaveLength(1); «assert»
});
`,
  },
  java: {
    file: 'ProductRepositoryIT.java',
    source: `// ProductRepositoryIT.java (Spring Boot 3.1+ + Testcontainers + JUnit 5)
@SpringBootTest
@Testcontainers
@Transactional // cô lập: mỗi test chạy trong một transaction, tự rollback khi xong «isolate»
class ProductRepositoryIT {
    @Container // static: một container cho cả class (context Spring còn được cache giữa các class) «container»
    @ServiceConnection // tự đặt spring.datasource.url/username/password theo cổng ngẫu nhiên «conn»
    static PostgreSQLContainer<?> pg = new PostgreSQLContainer<>("postgres:16-alpine"); «container»
    // Flyway chạy src/main/resources/db/migration khi context khởi động: đúng migration của production «migrate»
    // Container dừng khi class chạy xong; Ryuk dọn nếu JVM chết giữa chừng «cleanup»

    @Autowired ProductRepository repo;
    @Autowired JdbcTemplate jdbc;

    @Test
    void searchIsCaseInsensitive() { «test»
        jdbc.update("INSERT INTO products(name, stock) VALUES (?, ?)", "iPhone 15", 1); «seed»
        var got = repo.search("iphone"); «act»
        assertThat(got).hasSize(1); «assert»
    }
}
`,
  },
  csharp: {
    file: 'ProductRepoTests.cs',
    source: `// ProductRepoTests.cs (xUnit + Testcontainers.PostgreSql + Npgsql)
public sealed class PgFixture : IAsyncLifetime // một container cho cả class test
{
    public PostgreSqlContainer Pg { get; } = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build(); «container»
    public async Task InitializeAsync()
    {
        await Pg.StartAsync(); «container»
        await Migrator.RunAsync(Pg.GetConnectionString()); // đúng migration của production «migrate»
    }
    public Task DisposeAsync() => Pg.DisposeAsync().AsTask(); // Ryuk dọn nếu tiến trình chết «cleanup»
}

public class ProductRepoTests(PgFixture fx) : IClassFixture<PgFixture>
{
    [Fact]
    public async Task Search_IsCaseInsensitive() «test»
    {
        await using var conn = new NpgsqlConnection(fx.Pg.GetConnectionString()); // cổng ngẫu nhiên «conn»
        await conn.OpenAsync();
        await using var tx = await conn.BeginTransactionAsync(); // mỗi test một tx, không commit → rollback «isolate»
        await new NpgsqlCommand("INSERT INTO products(name, stock) VALUES ('iPhone 15', 1)", conn, tx).ExecuteNonQueryAsync(); «seed»
        var got = await new ProductRepo(conn, tx).SearchAsync("iphone"); «act»
        Assert.Single(got); «assert»
    }
}
`,
  },
  rust: {
    file: 'tests/product_repo.rs',
    source: `// tests/product_repo.rs (cargo test + testcontainers-modules + sqlx)
use testcontainers_modules::{postgres::Postgres, testcontainers::{runners::AsyncRunner, ImageExt}};

// Thực tế: bọc phần khởi động trong tokio::sync::OnceCell để mọi test dùng chung 1 container
#[tokio::test]
async fn search_khong_phan_biet_hoa_thuong() -> anyhow::Result<()> { «test»
    let pg = Postgres::default().with_tag("16-alpine").start().await?; «container»
    let port = pg.get_host_port_ipv4(5432).await?; // cổng ngẫu nhiên trên host «conn»
    let pool = PgPool::connect(&format!("postgres://postgres:postgres@127.0.0.1:{port}/postgres")).await?; «conn»
    sqlx::migrate!("./migrations").run(&pool).await?; // đúng migration của production «migrate»

    let mut tx = pool.begin().await?; // cô lập: mỗi test một transaction «isolate»
    sqlx::query("INSERT INTO products(name, stock) VALUES ('iPhone 15', 1)").execute(&mut *tx).await?; «seed»
    let got = ProductRepo::search(&mut *tx, "iphone").await?; «act»
    assert_eq!(got.len(), 1); «assert»
    Ok(()) // tx bị drop khi chưa commit → rollback; pg bị drop → container dừng «isolate,cleanup»
}
`,
  },
};

const SQL = `-- product_repo.sql: 4 câu trong repository, mỗi câu có một bug chỉ lộ trên PostgreSQL
-- (1) Tìm sản phẩm: LIKE của PostgreSQL phân biệt hoa thường
SELECT id, name FROM products WHERE name LIKE '%' || $1 || '%';
--   sửa: name ILIKE '%' || $1 || '%'  (bảng lớn: thêm index GIN pg_trgm)
-- (2) Đăng ký: code bắt lỗi bằng chuỗi "UNIQUE constraint failed" của SQLite
INSERT INTO users(email) VALUES (lower($1));
--   sửa: bắt theo SQLSTATE 23505 → 409, hoặc ON CONFLICT (email) DO NOTHING
-- (3) Doanh thu theo ngày: created_at là TIMESTAMPTZ, session TimeZone = UTC
SELECT created_at::date AS day, sum(total) FROM orders GROUP BY 1;
--   sửa: (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
-- (4) Trừ kho: đọc rồi mới ghi, không khoá dòng
SELECT stock FROM products WHERE id = $1;
--   sửa: SELECT stock FROM products WHERE id = $1 FOR UPDATE

-- Dọn dữ liệu sau mỗi test (cách "truncate")
TRUNCATE users, orders, products RESTART IDENTITY CASCADE;
-- Mỗi worker một database, nhân bản từ template đã chạy migration
CREATE DATABASE shop_w3 TEMPLATE shop_template;
`;

const CI = `# .github/workflows/test.yml
name: test
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest      # có Docker sẵn: Testcontainers chạy được
    services:                   # cách khác: service container do Actions quản lý
      postgres:
        image: postgres:16-alpine   # cùng major version với production
        env: { POSTGRES_PASSWORD: test, POSTGRES_DB: shop }
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 2s --health-retries 15
    env:
      DATABASE_URL: postgres://postgres:test@localhost:5432/shop
    steps:
      - uses: actions/checkout@v4
      - run: make migrate             # cùng migration với production
      - run: make test-unit           # nhanh, chạy trước, đỏ là dừng
      - run: make test-integration    # 4 worker, mỗi worker một DB
`;

/* ---------------- Kịch bản ---------------- */

interface Out {
  st: TestSt;
  info: string;
}

function isoOutcome(iso: Iso, par: boolean): { a: Out; b: Out; c: Out } {
  const ok = (info: string): Out => ({ st: 'pass', info });
  const bad = (info: string): Out => ({ st: 'fail', info });
  const fl = (info: string): Out => ({ st: 'flaky', info });
  switch (iso) {
    case 'shared':
      return par
        ? { a: fl('count = 1 hoặc 2 tuỳ lượt'), b: fl('23505 nếu chạy sau T_a'), c: ok('đã commit, worker thấy') }
        : { a: ok('count = 1'), b: bad('23505: an@x.com còn từ T_a'), c: ok('đã commit, worker thấy') };
    case 'rollback':
      return {
        a: ok('count = 1, rollback'),
        b: ok(par ? 'chờ khoá unique ~40 ms rồi qua' : 'T_a đã rollback'),
        c: bad('worker không thấy đơn chưa commit'),
      };
    case 'truncate':
      return par
        ? { a: fl('T_b TRUNCATE giữa chừng → count 0'), b: ok('chờ khoá TRUNCATE'), c: fl('đơn bị xoá trước khi worker đọc') }
        : { a: ok('count = 1'), b: ok('đã TRUNCATE sau T_a'), c: ok('commit thật, dọn sau') };
    default:
      return par
        ? { a: ok('DB shop_w1: count = 1'), b: ok('DB shop_w2: không đụng T_a'), c: ok('DB shop_w3: commit thật') }
        : { a: ok('DB shop_w1: count = 1'), b: ok('TRUNCATE sau T_a'), c: ok('commit thật, dọn sau') };
  }
}

/** Thời gian chạy 120 integration test (giây), không tính khởi động container và migration. */
function suiteTime(iso: Iso, par: boolean) {
  const n = 120;
  const base = 0.02;
  const per = iso === 'shared' ? 0 : iso === 'rollback' ? 0.001 : 0.015;
  const setup = iso === 'perworker' ? 0.15 : 0;
  const w = par ? 4 : 1;
  return setup + (n * (base + per)) / w + (par && iso === 'rollback' ? 0.05 : 0);
}

const ISO_NAME: Record<Iso, string> = {
  shared: 'dùng chung, không dọn',
  rollback: 'rollback transaction',
  truncate: 'TRUNCATE sau mỗi test',
  perworker: 'DB riêng mỗi worker',
};

function build(inputs: Record<string, unknown>) {
  const pg = String(inputs.db ?? 'postgres') !== 'memory';
  const iso = (['shared', 'rollback', 'truncate', 'perworker'].includes(String(inputs.isolation))
    ? String(inputs.isolation)
    : 'rollback') as Iso;
  const par = inputs.parallel === undefined ? false : Boolean(inputs.parallel);

  const r = recorder<S>({
    stages: STAGES.map(() => ({ st: 'wait' as StageSt, sub: '' })),
    dbKind: pg ? 'postgres' : 'memory',
    dbView: 'off',
    diffHl: -1,
    isoRows: [],
    workers: [{ id: 'w1', text: '(chưa chạy)', st: 'wait' }],
    tableTitle: 'Integration test của ProductRepo / UserRepo / OrderRepo',
    tests: [],
    prod: false,
    pkt: null,
    clock: 0,
    status: 'CI job bắt đầu trên runner ubuntu-latest',
    statusTone: 'muted',
  });
  const st = (s: S, i: number, v: StageSt, sub: string) => {
    s.stages[i] = { st: v, sub };
  };

  /* ---- A. Dựng môi trường ---- */
  r.step(
    {
      title: 'Vì sao cần chạy test với database thật',
      note: (
        <>
          <p>
            Unit test thay repository bằng stub/fake nên không bao giờ chạy câu SQL thật (bài{' '}
            <a href="#/lesson/unit-testing">Unit test, mock & kim tự tháp kiểm thử</a>). <b>Integration test</b> lấp chỗ trống đó: gọi
            repository với một PostgreSQL thật, chạy đúng migration của production, rồi kiểm dữ liệu đọc ra.
          </p>
          <p>
            Bài này chạy cùng một bộ test theo cách bạn chọn trong Inputs:{' '}
            <b>{pg ? 'PostgreSQL 16 thật trong container' : 'SQLite in-memory "cho nhanh"'}</b>, cô lập dữ liệu kiểu{' '}
            <b>{ISO_NAME[iso]}</b>, {par ? <b>4 worker song song</b> : <b>chạy tuần tự</b>}.
          </p>
        </>
      ),
      code: 'ci.yml:1-6',
      log: log.os('runner: ubuntu-latest · docker 26 · checkout a91f3c2'),
    },
    (s) => {
      st(s, 0, 'ok', '1 s');
      s.clock = 1;
    },
  );

  r.step(
    {
      title: pg ? 'Khởi động PostgreSQL trong container: 2,8 s' : 'Mở SQLite :memory: trong 5 ms',
      note: pg ? (
        <>
          <p>
            Testcontainers gọi Docker: kéo image <code>postgres:16-alpine</code> (~90 MB, lần đầu vài giây, có cache thì 0), chạy container,
            rồi <b>chờ</b> tới khi Postgres thật sự nhận kết nối. Postgres in dòng{' '}
            <code>database system is ready to accept connections</code> hai lần (lần đầu là server tạm lúc initdb), nên wait strategy chờ đủ 2
            lần hoặc thử kết nối được.
          </p>
          <p>
            Khởi động mất <b>2–5 giây</b>. Vì vậy dựng <b>một container cho cả suite</b> (TestMain, beforeAll, class fixture), không dựng lại
            cho từng test: 120 test × 3 s là 6 phút chỉ để chờ.
          </p>
        </>
      ) : (
        <>
          <p>
            SQLite chạy ngay trong tiến trình test, không cần Docker: mở <code>:memory:</code> mất vài mili giây. Đây là lý do nhiều đội
            chọn nó "cho nhanh".
          </p>
          <p>
            Nhưng SQLite là <b>một database khác</b>: khác kiểu dữ liệu, khác cách so sánh chuỗi, khác mã lỗi, khác cơ chế khoá. Mỗi DB{' '}
            <code>:memory:</code> chỉ sống trong một kết nối, nên pool thường bị đặt 1 kết nối. Các bước sau sẽ cho thấy cái giá.
          </p>
        </>
      ),
      code: 'test:@container',
      log: pg
        ? [log.os('🐳 Creating container for image postgres:16-alpine'), log.os('LOG: database system is ready to accept connections (×2)'), log.ok('container ready in 2.8s')]
        : log.ok('sqlite: opened :memory: (5 ms), pool max=1'),
    },
    (s) => {
      st(s, 1, 'ok', pg ? '2,8 s' : '5 ms');
      s.dbView = 'boot';
      s.clock += pg ? 2.8 : 0.005;
      s.status = pg ? 'PostgreSQL 16 đã sẵn sàng trong container' : 'SQLite in-memory đã mở';
      s.statusTone = pg ? 'net' : 'kernel';
    },
  );

  r.step(
    {
      title: pg ? 'Cổng ngẫu nhiên: 5432 trong container → 55001 trên host' : 'Chuỗi kết nối: file::memory:',
      note: pg ? (
        <p>
          Container lắng nghe cổng 5432 bên trong, Docker ánh xạ ra một <b>cổng ngẫu nhiên</b> trên host (ở đây 55001). Nhờ vậy nhiều job CI,
          hay Postgres cài sẵn trên máy dev, không giành nhau cổng 5432. Test đọc chuỗi kết nối từ container (
          <code>ConnectionString</code>, <code>getConnectionUri()</code>, <code>@ServiceConnection</code>) chứ không viết cứng.
        </p>
      ) : (
        <p>
          Chuỗi kết nối trỏ vào bộ nhớ của tiến trình. Mở kết nối thứ hai là có một database thứ hai, trống trơn. Vì thế mọi thao tác đi qua
          đúng 1 kết nối, kể cả khi code production dùng pool 10 kết nối.
        </p>
      ),
      code: 'test:@conn',
      log: pg ? log.os('DATABASE_URL=postgres://test:***@localhost:55001/shop') : log.os('DATABASE_URL=sqlite::memory:'),
    },
    (s) => {
      s.pkt = { text: pg ? ':55001 → :5432' : ':memory:', tone: pg ? 'net' : 'kernel' };
    },
  );

  r.step(
    {
      title: pg ? 'Chạy đúng 14 migration của production' : 'Migration của Postgres không chạy được trên SQLite',
      note: pg ? (
        <>
          <p>
            Test chạy <b>cùng các file migration</b> như production (golang-migrate, node-pg-migrate, Flyway, EF/DbUp, sqlx migrate): bảng,
            index <code>UNIQUE (lower(email))</code>, extension <code>pg_trgm</code>, kiểu <code>timestamptz</code>. 14 file mất 0,4 s.
          </p>
          <p>Bonus: migration hỏng (sai cú pháp, thiếu thứ tự) bị phát hiện ở CI, không phải lúc deploy.</p>
        </>
      ) : (
        <>
          <p>
            Migration viết cho Postgres có <code>CREATE EXTENSION pg_trgm</code>, <code>USING gin</code>, <code>DEFAULT now()</code>: SQLite
            báo lỗi cú pháp hoặc không có hàm. Đội đành dùng ORM tự sinh schema từ model (<code>AutoMigrate</code>,{' '}
            <code>ddl-auto=create</code>, <code>EnsureCreated</code>).
          </p>
          <p>
            Kết quả: schema lúc test <b>khác</b> schema production: thiếu index biểu thức, thiếu CHECK, kiểu cột khác. Test đang kiểm một hệ
            thống không tồn tại ngoài đời.
          </p>
        </>
      ),
      code: 'test:@migrate',
      log: pg
        ? log.ok('migrate: applied 001_users … 014_orders_created_at_tz (0.4s)')
        : [log.warn('near "EXTENSION": syntax error'), log.warn('fallback: ORM AutoMigrate (schema từ model)')],
    },
    (s) => {
      s.pkt = null;
      st(s, 2, pg ? 'ok' : 'fail', pg ? '0,4 s' : 'schema khác');
      s.dbView = 'schema';
      s.clock += pg ? 0.4 : 0.05;
      s.status = pg ? 'Schema giống production từng index' : 'Schema test ≠ schema production';
      s.statusTone = pg ? 'ok' : 'danger';
    },
  );

  r.step(
    {
      title: 'Seed: mỗi test tự chèn đúng dữ liệu nó cần',
      note: (
        <>
          <p>
            Dữ liệu mẫu nên <b>nhỏ và nằm ngay trong test</b>: test tìm kiếm chèn 1 sản phẩm "iPhone 15", test trừ kho chèn 1 sản phẩm stock
            = 1. Đọc test là thấy đủ đầu vào, không phải lục file seed 5.000 dòng.
          </p>
          <p>
            Dữ liệu dùng chung cho mọi test (danh mục, cấu hình) thì đưa vào migration hoặc template DB. Dùng hàm tạo dữ liệu
            (factory/builder) có giá trị mặc định hợp lệ để test chỉ ghi phần khác biệt.
          </p>
        </>
      ),
      code: 'test:@seed',
      log: log.app("INSERT INTO products(name, stock) VALUES ('iPhone 15', 1)"),
    },
    (s) => {
      st(s, 3, 'ok', 'trong từng test');
      st(s, 4, 'run', '');
      s.tests = BUGS.map((b) => ({ name: b.name, st: 'wait', info: '' }));
      s.tableTitle = '4 test của repository';
      s.dbView = 'diff';
      s.workers = [{ id: 'w1', text: 'chuẩn bị chạy 4 test', st: 'run' }];
      s.status = 'Chạy 4 test repository';
      s.statusTone = 'app';
    },
  );

  /* ---- B. Bốn bug ---- */
  const bugNotes: { pg: ReactNode; mem: ReactNode; code: string; q: string }[] = [
    {
      q: "LIKE '%iphone%'",
      code: 'product_repo.sql:2-3',
      pg: (
        <p>
          Trên PostgreSQL, <code>LIKE</code> <b>phân biệt hoa thường</b>: <code>'iPhone 15' LIKE '%iphone%'</code> là false. Repository trả
          0 kết quả, test đỏ. Sửa: <code>ILIKE</code>, hoặc <code>lower(name) LIKE lower($1)</code>; bảng lớn thì thêm index GIN{' '}
          <code>pg_trgm</code> vì <code>LIKE '%…%'</code> không dùng được B-tree.
        </p>
      ),
      mem: (
        <p>
          Trên SQLite, <code>LIKE</code> mặc định <b>không phân biệt hoa thường</b> với chữ ASCII, nên "iphone" khớp "iPhone 15": test xanh.
          PostgreSQL thì phân biệt. Cùng câu SQL, hai DB cho hai kết quả.
        </p>
      ),
    },
    {
      q: 'INSERT trùng',
      code: 'product_repo.sql:5-6',
      pg: (
        <p>
          Code xử lý trùng email bằng cách so chuỗi lỗi <code>"UNIQUE constraint failed"</code>, chép từ lúc dùng SQLite. Postgres báo{' '}
          <code>duplicate key value violates unique constraint "users_email_key"</code>, mã <b>SQLSTATE 23505</b>. Không khớp chuỗi, lỗi rơi
          xuống thành 500. Sửa: so theo mã lỗi (<code>pgconn.PgError.Code</code>, <code>err.code === '23505'</code>,{' '}
          <code>DuplicateKeyException</code>, <code>PostgresErrorCodes.UniqueViolation</code>), hoặc <code>ON CONFLICT DO NOTHING</code>.
        </p>
      ),
      mem: (
        <p>
          SQLite báo đúng chuỗi <code>UNIQUE constraint failed: users.email</code> mà code đang so, nên trả 409: xanh. Trên Postgres, chuỗi
          lỗi và mã lỗi khác hẳn (SQLSTATE 23505), code không nhận ra và trả 500.
        </p>
      ),
    },
    {
      q: '::date',
      code: 'product_repo.sql:8-9',
      pg: (
        <p>
          Đơn đặt lúc <b>00:30 ngày 01/12 giờ Việt Nam</b> = 17:30 ngày 30/11 UTC. Cột <code>timestamptz</code> lưu đúng thời điểm, nhưng{' '}
          <code>created_at::date</code> đổi theo <code>TimeZone</code> của session, mà container (và nhiều server) để UTC. Đơn rơi sang ngày
          30/11: test đỏ. Sửa: <code>(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date</code>. Chi tiết ở bài{' '}
          <a href="#/lesson/timestamps-timezone">Lưu thời gian & múi giờ</a>.
        </p>
      ),
      mem: (
        <p>
          SQLite không có kiểu thời gian: nó lưu nguyên chuỗi <code>2026-12-01 00:30:00</code> giờ địa phương mà app ghi vào, cắt ngày ra
          đúng 01/12: xanh. Trên Postgres, <code>timestamptz</code> được quy về UTC và cắt ngày theo múi giờ của session.
        </p>
      ),
    },
    {
      q: 'SELECT stock',
      code: 'product_repo.sql:11-12',
      pg: (
        <p>
          Test bắn 2 lời gọi <code>Buy()</code> qua 2 kết nối cùng lúc vào món có stock = 1. Cả hai <code>SELECT stock</code> đều thấy 1, cả
          hai trừ kho: bán 2 món, stock = −1. Ở READ COMMITTED, đọc thường không khoá dòng. Sửa: <code>SELECT … FOR UPDATE</code> để giao dịch
          sau phải chờ, hoặc <code>UPDATE … SET stock = stock - 1 WHERE stock &gt; 0</code>. Xem bài{' '}
          <a href="#/lesson/transactions-acid">Transaction & ACID</a>.
        </p>
      ),
      mem: (
        <p>
          Pool SQLite chỉ có 1 kết nối, nên 2 lời gọi "song song" thực ra xếp hàng chạy lần lượt: không bao giờ có race, test xanh. (SQLite
          còn không hỗ trợ <code>FOR UPDATE</code>.) Production dùng Postgres với pool 10 kết nối, race xảy ra thật.
        </p>
      ),
    },
  ];
  BUGS.forEach((b, i) => {
    const n = bugNotes[i];
    r.step(
      {
        title: `Test ${i + 1}: ${b.name} → ${pg ? 'ĐỎ' : 'xanh'}`,
        note: pg ? n.pg : n.mem,
        code: n.code,
        log: pg ? log.warn(`✗ ${b.name}: got ${b.pg}`) : log.ok(`✓ ${b.name} (${b.mem})`),
      },
      (s) => {
        s.tests[i] = { name: b.name, st: pg ? 'fail' : 'pass', info: pg ? b.pg : b.mem };
        s.diffHl = i;
        s.workers = [{ id: 'w1', text: `test ${i + 1}: ${b.name}`, st: pg ? 'fail' : 'pass' }];
        s.pkt = { text: n.q, tone: pg ? 'danger' : 'kernel' };
        s.clock += pg ? 0.03 : 0.002;
        s.status = pg ? `Postgres thật lộ bug ${i + 1}/4` : `Xanh trên SQLite (${i + 1}/4)`;
        s.statusTone = pg ? 'danger' : 'ok';
      },
    );
  });

  if (pg) {
    r.step(
      {
        title: 'Sửa 4 chỗ: ILIKE, mã lỗi 23505, AT TIME ZONE, FOR UPDATE',
        note: (
          <p>
            Bốn bug, cả bốn đều nằm ở ranh giới giữa code và database: cú pháp so sánh chuỗi, mã lỗi, kiểu thời gian, khoá. Không unit test
            nào với stub bắt được chúng, vì stub không có ranh giới đó. Sửa xong mất 20 phút; nếu lọt ra production, mỗi bug tốn một buổi điều
            tra và vài trăm khách bị ảnh hưởng.
          </p>
        ),
        code: 'product_repo.sql:4,7,10,13',
        log: log.app('fix(repo): ILIKE, map 23505 → 409, AT TIME ZONE, FOR UPDATE'),
      },
      (s) => {
        s.pkt = null;
        s.diffHl = -1;
        s.status = 'Sửa ở đúng chỗ: SQL và cách bắt lỗi của repository';
        s.statusTone = 'app';
      },
    );
    r.step(
      {
        title: 'Chạy lại: 4/4 xanh, cả suite 1,1 s',
        note: (
          <p>
            Cả 4 test xanh. Toàn bộ chi phí so với SQLite: 2,8 s khởi động container + 0,4 s migration, một lần cho cả suite. Đổi lại, cái xanh
            này có nghĩa: cùng phiên bản Postgres, cùng schema, cùng hành vi như production.
          </p>
        ),
        code: 'test:@act,@assert',
        log: log.ok('PASS  4 tests  (container 2.8s, migrate 0.4s, tests 0.12s)'),
      },
      (s) => {
        s.tests = BUGS.map((b) => ({ name: b.name, st: 'pass', info: 'đã sửa' }));
        s.workers = [{ id: 'w1', text: '4/4 test repository xanh', st: 'pass' }];
        s.clock += 0.12;
        s.status = '4/4 xanh trên PostgreSQL thật';
        s.statusTone = 'ok';
      },
    );
  } else {
    r.step(
      {
        title: 'CI xanh, deploy… và 4 bug ra production',
        note: (
          <>
            <p>
              Suite xanh trong 0,1 s, đội tự tin deploy. Trong tuần đầu, cả 4 hành vi khác biệt đều lộ ra trước người dùng thật (bảng dưới).
              Không bug nào bị code sai theo nghĩa thông thường: code đúng với SQLite, sai với PostgreSQL.
            </p>
          </>
        ),
        code: 'product_repo.sql:3,6,9,12',
        log: [log.warn('prod: 23505 duplicate key → HTTP 500 (312/ngày)'), log.warn('prod: stock = -37 sau flash sale')],
      },
      (s) => {
        s.pkt = null;
        s.prod = true;
        s.diffHl = -1;
        s.tableTitle = 'Production, tuần đầu sau deploy';
        s.status = 'Test xanh trên DB giả, đỏ trên DB thật của khách hàng';
        s.statusTone = 'danger';
      },
    );
    r.step(
      {
        title: 'Chuyển sang PostgreSQL thật: 4 test đỏ đúng chỗ',
        note: (
          <p>
            Đổi DB test sang PostgreSQL thật (chọn Inputs "PostgreSQL thật" để xem từng bước): cùng 4 test đỏ ngay ở CI, trước khi có khách
            nào thấy. Thêm 3,2 s mỗi lần chạy (container + migration) là cái giá rất rẻ. Nguyên tắc: <b>test trên cùng loại và cùng phiên bản
            DB với production</b>.
          </p>
        ),
        code: 'test:@container',
        log: log.warn('postgres:16 → ✗ 4 failed (đúng 4 bug ở production)'),
      },
      (s) => {
        s.prod = false;
        s.dbKind = 'postgres';
        s.tableTitle = '4 test của repository, chạy lại trên PostgreSQL';
        s.tests = BUGS.map((b) => ({ name: b.name, st: 'fail', info: b.pg }));
        s.workers = [{ id: 'w1', text: 'chạy lại 4 test trên postgres:16', st: 'fail' }];
        s.dbView = 'diff';
        s.status = 'Từ đây trở đi: PostgreSQL thật trong container';
        s.statusTone = 'net';
      },
    );
  }

  /* ---- C. Cô lập ---- */
  const out = isoOutcome(iso, par);
  const W = par ? ['w1', 'w2', 'w3', 'w4'] : ['w1'];
  const dbOf = (w: string) => (iso === 'perworker' ? `shop_${w}` : 'shop');
  r.step(
    {
      title: `Cả suite 120 test, cô lập: ${ISO_NAME[iso]}`,
      note: (
        <>
          <p>
            Suite thật có 120 integration test dùng chung một container. Ta theo dõi 3 test: <b>T_a</b> tạo user <code>an@x.com</code> rồi
            đếm phải được 1; <b>T_b</b> cũng tạo <code>an@x.com</code> (email là UNIQUE); <b>T_c</b> gọi <code>OrderService.Place()</code>,
            service <i>tự commit</i>, rồi worker gửi email đọc đơn qua <i>kết nối khác</i>.
          </p>
          <p>
            {iso === 'shared' && 'Không dọn gì: dữ liệu test trước để lại cho test sau.'}
            {iso === 'rollback' && 'Mỗi test chạy trong một transaction, cuối test ROLLBACK: dọn gần như miễn phí (~1 ms).'}
            {iso === 'truncate' && 'Sau mỗi test chạy TRUNCATE mọi bảng: dữ liệu được commit thật, dọn mất ~15 ms.'}
            {iso === 'perworker' &&
              'Mỗi worker có database riêng, tạo bằng CREATE DATABASE … TEMPLATE (đã migrate sẵn, ~150 ms), trong worker vẫn TRUNCATE sau mỗi test.'}{' '}
            {par ? 'Chạy 4 worker song song.' : 'Chạy tuần tự trên 1 worker.'}
            {!pg && ' (Phần này giả sử đội đã chuyển sang PostgreSQL thật.)'}
          </p>
        </>
      ),
      code: iso === 'rollback' ? 'test:@isolate' : iso === 'truncate' ? 'product_repo.sql:15-16' : iso === 'perworker' ? 'product_repo.sql:17-18' : 'test:@seed',
      log: log.os(`run: 120 tests · isolation=${iso} · workers=${W.length}`),
    },
    (s) => {
      s.dbKind = 'postgres';
      s.dbView = 'iso';
      s.isoRows = [];
      s.pkt = null;
      s.tableTitle = `3 test để quan sát (trong 120) · ${ISO_NAME[iso]}`;
      s.tests = [
        { name: 'T_a: tạo an@x.com, đếm user = 1', st: 'wait', info: '' },
        { name: 'T_b: tạo an@x.com (email UNIQUE)', st: 'wait', info: '' },
        { name: 'T_c: đặt hàng, worker đọc qua kết nối khác', st: 'wait', info: '' },
      ];
      s.workers = W.map((w) => ({ id: w, text: iso === 'perworker' ? `sẵn sàng · DB ${dbOf(w)}` : 'sẵn sàng', st: 'wait' }));
      s.status = `Cô lập: ${ISO_NAME[iso]} · ${par ? '4 worker song song' : 'tuần tự'}`;
      s.statusTone = 'app';
    },
  );

  // T_a
  const aNote: ReactNode =
    iso === 'shared' && par ? (
      <p>
        T_a (w1) và T_b (w2) chạy <b>cùng lúc</b> trên cùng database <code>shop</code>. Ai INSERT trước thì thắng, người sau nhận 23505. Đếm
        user lúc nào cũng có thể ra 1 hoặc 2 tuỳ T_b đã chèn hay chưa. Kết quả phụ thuộc lịch chạy của CPU: <b>flaky</b>.
      </p>
    ) : iso === 'truncate' && par ? (
      <p>
        T_a chèn <code>an@x.com</code> và commit. Cùng lúc ở w2, T_b vừa xong và chạy <code>TRUNCATE users, …</code>: dòng của T_a biến mất
        trước khi T_a kịp đếm. T_a nhận count = 0 và đỏ, nhưng chỉ khi hai test trùng thời điểm: <b>flaky</b>. TRUNCATE dọn{' '}
        <i>cả database</i>, không chỉ dữ liệu của test vừa chạy.
      </p>
    ) : iso === 'rollback' ? (
      <p>
        T_a mở transaction, chèn <code>an@x.com</code>, đếm trong cùng transaction: 1. Cuối test <code>ROLLBACK</code>, dòng biến mất như chưa
        từng có, không tốn I/O ghi. Rất nhanh, và các test khác (kết nối khác) không bao giờ thấy dòng chưa commit này.
      </p>
    ) : iso === 'perworker' ? (
      <p>
        T_a chạy trên database <code>{dbOf('w1')}</code> của riêng w1: chèn, commit, đếm được 1.{' '}
        {par ? 'Các worker khác ghi vào database khác, không thể đụng nhau.' : 'Sau test, TRUNCATE dọn database của worker này.'}
      </p>
    ) : (
      <p>
        T_a chèn <code>an@x.com</code>, commit, đếm được 1: xanh. {iso === 'shared' ? 'Nhưng không ai dọn dòng này.' : 'Sau test, TRUNCATE dọn hết bảng.'}
      </p>
    );
  r.step(
    {
      title: `T_a: tạo an@x.com rồi đếm → ${out.a.st === 'pass' ? 'xanh' : out.a.st === 'flaky' ? 'lúc xanh lúc đỏ' : 'đỏ'}`,
      note: aNote,
      code: iso === 'rollback' ? 'test:@isolate,@seed' : 'test:@seed,@assert',
      log: out.a.st === 'pass' ? log.ok(`✓ T_a (${out.a.info})`) : log.warn(`~ T_a (${out.a.info})`),
    },
    (s) => {
      s.tests[0] = { name: s.tests[0].name, ...out.a };
      s.workers[0] = { id: 'w1', text: 'T_a: INSERT an@x.com; SELECT count(*)', st: out.a.st };
      if (par) s.workers[1] = { id: 'w2', text: 'T_b: INSERT an@x.com (cùng lúc)', st: 'run' };
      s.isoRows = [
        {
          db: dbOf('w1'),
          email: 'an@x.com',
          by: 'T_a',
          state: iso === 'rollback' ? 'trong tx, chưa commit' : 'đã commit',
          tone: iso === 'rollback' ? 'kernel' : undefined,
        },
      ];
      if (iso === 'shared' && par) s.isoRows.push({ db: 'shop', email: 'an@x.com', by: 'T_b', state: '23505 hoặc thắng', tone: 'danger' });
      if (iso === 'truncate' && par) s.isoRows[0] = { db: 'shop', email: 'an@x.com', by: 'T_a', state: 'bị T_b TRUNCATE mất', tone: 'danger' };
      s.clock += 0.02;
    },
  );

  // T_b
  const bNote: ReactNode =
    iso === 'shared' && !par ? (
      <p>
        T_b chèn <code>an@x.com</code> nhưng dòng của T_a vẫn nằm đó: <code>duplicate key value violates unique constraint</code>, đỏ. Chạy
        riêng T_b thì xanh. Test <b>phụ thuộc thứ tự</b>: đổi thứ tự hay chạy lại trên máy dev (DB không xoá giữa các lần) là kết quả đổi
        theo.
      </p>
    ) : iso === 'shared' ? (
      <p>
        Lần này T_b thắng cuộc đua, lần sau có thể thua. Chạy lại 10 lần ra 10 kết quả khác nhau. Không có lỗi nào trong code production: lỗi
        nằm ở chỗ các test dùng chung dữ liệu.
      </p>
    ) : iso === 'rollback' && par ? (
      <p>
        T_b (w2) chèn <code>an@x.com</code> trong lúc transaction của T_a chưa kết thúc. Index UNIQUE buộc T_b <b>chờ</b> xem T_a commit hay
        rollback. T_a rollback, T_b chèn được: xanh, nhưng mất thêm ~40 ms chờ khoá. Nhiều test cùng chèn một giá trị UNIQUE sẽ xếp hàng chờ
        nhau.
      </p>
    ) : iso === 'truncate' && par ? (
      <p>
        <code>TRUNCATE</code> cần khoá ACCESS EXCLUSIVE trên bảng: nó chờ mọi truy vấn đang đọc bảng xong, và chặn mọi truy vấn mới tới khi
        xong. Các worker liên tục chờ nhau, chạy song song mà gần như tuần tự. T_b xanh, nhưng đã phá dữ liệu của T_a.
      </p>
    ) : iso === 'perworker' && par ? (
      <p>
        T_b chạy trên <code>{dbOf('w2')}</code>: không thấy dòng của T_a, không chờ khoá của ai. Chèn được, xanh. Đây là lý do chính để chọn
        "DB riêng mỗi worker" khi chạy song song.
      </p>
    ) : (
      <p>
        Dòng của T_a đã {iso === 'rollback' ? 'bị rollback' : 'bị TRUNCATE'}, database sạch như mới. T_b chèn <code>an@x.com</code> được:
        xanh. Mỗi test bắt đầu từ cùng một trạng thái, nên thứ tự chạy không quan trọng.
      </p>
    );
  r.step(
    {
      title: `T_b: tạo an@x.com → ${out.b.st === 'pass' ? 'xanh' : out.b.st === 'flaky' ? 'lúc xanh lúc đỏ' : 'đỏ (23505)'}`,
      note: bNote,
      code: iso === 'truncate' || iso === 'perworker' ? 'product_repo.sql:15-16' : iso === 'rollback' ? 'test:@isolate' : 'test:@seed',
      log: out.b.st === 'pass' ? log.ok(`✓ T_b (${out.b.info})`) : log.warn(`${out.b.st === 'fail' ? '✗' : '~'} T_b (${out.b.info})`),
    },
    (s) => {
      s.tests[1] = { name: s.tests[1].name, ...out.b };
      const wb = par ? 'w2' : 'w1';
      const wi = par ? 1 : 0;
      s.workers[wi] = { id: wb, text: 'T_b: INSERT an@x.com', st: out.b.st };
      if (iso === 'shared') {
        s.isoRows = [
          { db: 'shop', email: 'an@x.com', by: 'T_a', state: 'đã commit, không ai dọn', tone: 'danger' },
          { db: 'shop', email: 'an@x.com', by: 'T_b', state: par ? '23505 hoặc thắng' : 'lỗi 23505', tone: 'danger' },
        ];
      } else if (iso === 'rollback') {
        s.isoRows = [
          { db: 'shop', email: 'an@x.com', by: 'T_a', state: 'đã rollback', tone: 'muted' },
          { db: 'shop', email: 'an@x.com', by: 'T_b', state: par ? 'chờ khoá rồi chèn (tx)' : 'trong tx, chưa commit', tone: 'kernel' },
        ];
      } else if (iso === 'truncate') {
        s.isoRows = [{ db: 'shop', email: 'an@x.com', by: 'T_b', state: par ? 'commit, rồi TRUNCATE cả bảng' : 'đã commit', tone: par ? 'danger' : undefined }];
      } else {
        s.isoRows = par
          ? [
              { db: 'shop_w1', email: 'an@x.com', by: 'T_a', state: 'đã commit' },
              { db: 'shop_w2', email: 'an@x.com', by: 'T_b', state: 'đã commit' },
            ]
          : [{ db: 'shop_w1', email: 'an@x.com', by: 'T_b', state: 'đã commit (T_a đã dọn)' }];
      }
      s.clock += 0.02;
    },
  );

  // T_c
  const cNote: ReactNode =
    iso === 'rollback' ? (
      <>
        <p>
          T_c đỏ vì một lý do khác hẳn. <code>OrderService.Place()</code> ghi đơn, sau đó worker gửi email đọc đơn qua <b>kết nối khác</b>.
          Đơn nằm trong transaction của test, chưa commit, nên kết nối khác không thấy: worker báo "không tìm thấy đơn", test đỏ hoặc treo
          tới timeout.
        </p>
        <p>
          Ngược lại, nếu service tự lấy kết nối từ pool và tự commit (không dùng transaction của test), đơn được commit thật và{' '}
          <b>không bị rollback</b>: rác rò sang test sau. Rollback chỉ hợp với code dùng đúng một kết nối do test truyền vào.
        </p>
      </>
    ) : iso === 'truncate' && par ? (
      <p>
        Đơn của T_c được commit thật, nhưng một worker khác chạy TRUNCATE trước khi worker email kịp đọc: "không tìm thấy đơn". Chỉ đỏ khi
        trùng thời điểm, nên khó tái hiện trên máy dev: <b>flaky</b>.
      </p>
    ) : (
      <p>
        Service tự commit, worker đọc qua kết nối khác và thấy đơn vì dữ liệu đã thật sự nằm trong database
        {iso === 'perworker' ? ` ${dbOf(par ? 'w3' : 'w1')}` : ''}: xanh. Đây là ưu điểm của các cách dọn <i>sau khi commit</i> (TRUNCATE, DB
        riêng): test được cả code tự quản lý transaction, nhiều kết nối, job nền.
      </p>
    );
  r.step(
    {
      title: `T_c: đặt hàng + worker đọc qua kết nối khác → ${out.c.st === 'pass' ? 'xanh' : out.c.st === 'flaky' ? 'lúc xanh lúc đỏ' : 'đỏ'}`,
      note: cNote,
      code: iso === 'rollback' ? 'test:@isolate' : 'test:@act,@assert',
      log: out.c.st === 'pass' ? log.ok(`✓ T_c (${out.c.info})`) : log.warn(`${out.c.st === 'fail' ? '✗' : '~'} T_c (${out.c.info})`),
    },
    (s) => {
      s.tests[2] = { name: s.tests[2].name, ...out.c };
      const wc = par ? 'w3' : 'w1';
      const wi = par ? 2 : 0;
      s.workers[wi] = { id: wc, text: 'T_c: Place() + worker email', st: out.c.st };
      if (par) s.workers[3] = { id: 'w4', text: '117 test khác', st: 'run' };
      s.isoRows = [
        {
          db: dbOf(wc),
          email: 'order #1',
          by: 'T_c',
          state:
            iso === 'rollback'
              ? 'trong tx test, worker không thấy'
              : iso === 'truncate' && par
                ? 'bị TRUNCATE trước khi đọc'
                : 'đã commit, worker thấy',
          tone: out.c.st === 'pass' ? 'ok' : 'danger',
        },
      ];
      s.pkt = { text: 'kết nối #2', tone: out.c.st === 'pass' ? 'ok' : 'danger' };
      s.clock += 0.04;
    },
  );

  // Tổng kết suite
  const tSuite = suiteTime(iso, par);
  const fails = [out.a, out.b, out.c].filter((o) => o.st !== 'pass').length;
  r.step(
    {
      title: `Suite xong: ${tSuite.toFixed(1)} s, ${fails === 0 ? 'xanh ổn định' : `${fails} test có vấn đề`}`,
      note: (
        <>
          <p>
            120 test với <b>{ISO_NAME[iso]}</b>, {par ? '4 worker' : '1 worker'}: <b>{tSuite.toFixed(2)} s</b> (chưa tính 3,2 s container +
            migration).{' '}
            {iso === 'shared' && 'Nhanh nhất vì không dọn gì, nhưng kết quả phụ thuộc thứ tự và lịch chạy: không dùng được.'}
            {iso === 'rollback' &&
              'Nhanh gần bằng không dọn. Hợp với test repository dùng một kết nối; không test được code tự commit, nhiều kết nối, hay job nền.'}
            {iso === 'truncate' &&
              (par
                ? 'TRUNCATE xoá dữ liệu của test đang chạy ở worker khác: TRUNCATE chỉ an toàn khi chạy tuần tự, hoặc mỗi worker một DB.'
                : 'Đúng với mọi loại code, đổi lại mỗi test tốn thêm ~15 ms cho TRUNCATE.')}
            {iso === 'perworker' &&
              (par
                ? 'Vừa đúng với mọi loại code, vừa song song an toàn: lựa chọn tốt cho suite lớn.'
                : 'Với 1 worker thì giống TRUNCATE; lợi ích thật xuất hiện khi bật chạy song song.')}
          </p>
          <p>
            Một mẹo hay dùng: tạo <code>shop_template</code> đã migrate một lần, mỗi worker <code>CREATE DATABASE … TEMPLATE shop_template</code>{' '}
            (sao chép file, nhanh hơn chạy lại 14 migration).
          </p>
        </>
      ),
      code: iso === 'perworker' ? 'product_repo.sql:17-18' : iso === 'truncate' ? 'product_repo.sql:15-16' : 'test:@isolate',
      log:
        fails === 0
          ? log.ok(`PASS 120 tests in ${tSuite.toFixed(2)}s (workers=${W.length})`)
          : log.warn(`FAIL ${fails}/3 test quan sát không ổn định · ${tSuite.toFixed(2)}s`),
    },
    (s) => {
      s.pkt = null;
      s.workers = s.workers.map((w) => ({ ...w, st: w.st === 'run' ? 'pass' : w.st }));
      st(s, 4, fails === 0 ? 'ok' : 'fail', `${tSuite.toFixed(1)} s`);
      s.clock += tSuite;
      s.status = fails === 0 ? `Xanh ổn định · ${ISO_NAME[iso]}` : `${fails} test không đáng tin · ${ISO_NAME[iso]}`;
      s.statusTone = fails === 0 ? 'ok' : 'danger';
    },
  );

  /* ---- D. CI ---- */
  r.step(
    {
      title: 'Trong CI: một container cho cả suite, dọn khi xong',
      note: (
        <>
          <p>
            Có hai cách có Postgres trong GitHub Actions. (1) <b>Testcontainers</b>: test tự dựng container, chạy giống hệt trên máy dev và
            CI, cần Docker. (2) <b>Service container</b> khai báo trong YAML (bên trái): Actions khởi động Postgres trước các step, chờ{' '}
            <code>pg_isready</code> qua health check.
          </p>
          <p>
            Thứ tự trong pipeline: unit test trước (vài giây, đỏ là dừng), integration test sau. Xong job, container bị xoá; nếu tiến trình
            test chết giữa chừng, container phụ <b>Ryuk</b> của Testcontainers dọn giúp, không để container mồ côi trên runner. Xem thêm bài{' '}
            <a href="#/lesson/cicd-deploy">CI/CD & deploy</a>.
          </p>
        </>
      ),
      code: 'ci.yml:7-21',
      log: [log.os('Stop and remove container: postgres (ryuk)'), log.ok('job test: success')],
    },
    (s) => {
      st(s, 5, 'ok', '0,3 s');
      s.clock += 0.3;
      s.status = 'Job CI xong, container đã được dọn';
      s.statusTone = 'ok';
    },
  );

  const tips = [
    !pg ? 'Đổi "DB dùng khi test" sang PostgreSQL thật để thấy 4 bug bị bắt ngay ở CI.' : 'Đổi sang SQLite in-memory để thấy 4 bug lọt ra production.',
    iso === 'rollback' ? 'Đổi cách cô lập sang "DB riêng mỗi worker" và bật chạy song song.' : 'Thử "rollback transaction" để thấy T_c đỏ vì kết nối khác.',
  ];
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <ul>
            <li>
              Integration test chạy repository với <b>đúng loại, đúng phiên bản DB</b> và đúng migration của production. DB giả lập in-memory
              cho cái xanh giả: LIKE, mã lỗi, múi giờ, khoá đều khác.
            </li>
            <li>
              Container khởi động 2–5 s: dựng một lần cho cả suite. Cổng ngẫu nhiên, chuỗi kết nối đọc từ container.
            </li>
            <li>
              Cô lập dữ liệu: rollback nhanh nhưng chỉ cho code một kết nối; TRUNCATE đúng nhưng không song song được; DB riêng mỗi worker vừa
              đúng vừa song song. Không dọn thì test phụ thuộc thứ tự và flaky.
            </li>
          </ul>
          <p>{tips.join(' ')}</p>
        </>
      ),
      code: 'test:@container,@isolate,@assert',
      log: log.ok('done'),
    },
    (s) => {
      s.status = 'DB thật, một container, mỗi test một trạng thái sạch';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ST_ICON: Record<TestSt, string> = { wait: '…', run: '▶', pass: '✓', fail: '✗', flaky: '~' };
const ST_TONE: Record<TestSt, Tone> = { wait: 'muted', run: 'app', pass: 'ok', fail: 'danger', flaky: 'kernel' };
const SG_TONE: Record<StageSt, Tone> = { wait: 'muted', run: 'app', ok: 'ok', fail: 'danger' };

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const pg = s.dbKind === 'postgres';
  return (
    <Stage label="Integration test với PostgreSQL thật">
      {/* Pipeline */}
      {STAGES.map((t, i) => (
        <g key={t}>
          <Box x={20 + i * 154} y={14} w={142} h={52} title={t} sub={s.stages[i].sub || ' '} tone={SG_TONE[s.stages[i].st]} active={s.stages[i].st === 'run'} />
          {i < STAGES.length - 1 && <Wire from={[162 + i * 154, 40]} to={[174 + i * 154, 40]} tone="muted" arrow="end" />}
        </g>
      ))}
      <Label x={940} y={84} anchor="end" size={13} tone="muted" mono>
        t = {s.clock.toFixed(2)} s
      </Label>

      {/* Test runner */}
      <Box
        x={20}
        y={92}
        w={400}
        h={210}
        title="Tiến trình test"
        sub={s.workers.length > 1 ? `${s.workers.length} worker song song` : '1 worker, chạy tuần tự'}
        tone="app"
        active={s.workers.some((w) => w.st === 'run')}
      >
        {s.workers.map((w, i) => {
          const t = ST_TONE[w.st];
          return (
            <g key={w.id} className={`tone-${t}`}>
              <rect x={12} y={52 + i * 37} width={376} height={30} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
              <text x={22} y={72 + i * 37} fontSize={12} className="mono" fontWeight={700}>
                {w.id}
              </text>
              <text x={52} y={72 + i * 37} fontSize={13}>
                {w.text}
              </text>
              <text x={376} y={72 + i * 37} fontSize={15} textAnchor="end" fontWeight={700} className="tone-text">
                {ST_ICON[w.st]}
              </text>
            </g>
          );
        })}
      </Box>

      <Wire from={[420, 196]} to={[520, 196]} tone={pg ? 'net' : 'kernel'} arrow="both" active={!!s.pkt} />
      <Packet key="q" x={470} y={222} layers={[{ text: s.pkt?.text ?? '·', tone: s.pkt?.tone ?? 'app' }]} visible={!!s.pkt} />

      {/* DB */}
      <Box
        x={520}
        y={92}
        w={420}
        h={210}
        title={pg ? 'PostgreSQL 16 · container' : 'SQLite :memory: · trong tiến trình'}
        sub={s.dbView === 'off' ? 'chưa khởi động' : pg ? 'postgres:16-alpine · localhost:55001' : 'pool max = 1 kết nối'}
        tone={pg ? 'net' : 'kernel'}
        active={s.dbView !== 'off'}
        dashed={s.dbView === 'off'}
      />
      <DbView s={s} />

      {/* Bảng dưới */}
      <Html x={20} y={310} w={920} h={160}>
        {s.prod ? (
          <MiniTable
            title="Production, tuần đầu sau deploy"
            tone="danger"
            head={['#', 'người dùng thấy gì']}
            rows={BUGS.map((b, i) => [String(i + 1), b.prod])}
          />
        ) : (
          <MiniTable
            title={s.tableTitle}
            tone={s.tests.some((t) => t.st === 'fail' || t.st === 'flaky') ? 'danger' : s.tests.length && s.tests.every((t) => t.st === 'pass') ? 'ok' : 'muted'}
            head={['', 'test', 'kết quả']}
            rows={s.tests.map((t) => [
              <b key="i" style={{ color: `var(--c-${ST_TONE[t.st]})` }}>
                {ST_ICON[t.st]}
              </b>,
              t.name,
              t.info,
            ])}
            empty="(chưa chạy test nào)"
          />
        )}
      </Html>

      <Box x={20} y={476} w={920} h={50} title={s.status} tone={s.statusTone} />
    </Stage>
  );
}

function DbView({ s }: { s: S }) {
  const pg = s.dbKind === 'postgres';
  const X = 532;
  const Y = 138;
  const W = 396;
  const H = 156;
  if (s.dbView === 'off')
    return (
      <Label x={730} y={210} anchor="middle" size={14} tone="muted">
        (chưa có database)
      </Label>
    );
  if (s.dbView === 'boot')
    return (
      <Html x={X} y={Y} w={W} h={H}>
        <MiniTable
          tone={pg ? 'net' : 'kernel'}
          head={['', '']}
          rows={
            pg
              ? [
                  ['image', 'postgres:16-alpine'],
                  ['cổng', '5432 (container) → 55001 (host)'],
                  ['khởi động', '2,8 s, chờ "ready" ×2'],
                  ['bảng', '(chưa có, chờ migration)'],
                ]
              : [
                  ['engine', 'SQLite 3.46 trong tiến trình'],
                  ['vòng đời', 'mất khi đóng kết nối'],
                  ['khởi động', '5 ms'],
                  ['bảng', '(chưa có)'],
                ]
          }
        />
      </Html>
    );
  if (s.dbView === 'schema')
    return (
      <Html x={X} y={Y} w={W} h={H}>
        <MiniTable
          tone={pg ? 'ok' : 'danger'}
          head={['đối tượng', 'trong DB test']}
          rows={
            pg
              ? [
                  ['schema_migrations', '14 phiên bản, như production'],
                  ['users', 'UNIQUE (lower(email))'],
                  ['products', 'index GIN pg_trgm(name)'],
                  ['orders.created_at', 'timestamptz'],
                ]
              : [
                  ['schema_migrations', 'không có (ORM tự sinh)'],
                  ['users', 'UNIQUE (email), thiếu lower()'],
                  ['products', 'không có index trigram'],
                  ['orders.created_at', 'TEXT'],
                ]
          }
        />
      </Html>
    );
  if (s.dbView === 'diff')
    return (
      <Html x={X} y={Y} w={W} h={H}>
        <MiniTable
          tone={pg ? 'net' : 'kernel'}
          head={['tình huống', pg ? 'PostgreSQL làm gì' : 'SQLite làm gì']}
          rows={DIFF.map((d) => [d.k, pg ? d.pg : d.mem])}
          highlight={s.diffHl >= 0 ? [s.diffHl] : []}
        />
      </Html>
    );
  return (
    <Html x={X} y={Y} w={W} h={H}>
      <MiniTable
        tone="net"
        head={['database', 'dữ liệu', 'của', 'trạng thái']}
        rows={s.isoRows.map((r) => [
          r.db,
          r.email,
          r.by,
          <span key="s" style={{ color: r.tone ? `var(--c-${r.tone})` : undefined }}>
            {r.state}
          </span>,
        ])}
        empty="(sạch: chưa có dòng nào)"
      />
    </Html>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần integration test với database thật</h2>
      <p>
        Unit test dùng stub/fake cho repository, nên phần nguy hiểm nhất của backend, ranh giới giữa code và database, không được kiểm: câu
        SQL, migration, ràng buộc, kiểu dữ liệu, khoá, transaction. <b>Integration test</b> gọi repository (hoặc cả API) với một database thật
        và kiểm dữ liệu đọc ra. Nó chậm hơn unit test cỡ 10–100 lần, nhưng bắt được những lỗi không cách nào khác bắt được trước production.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Khởi động DB</b>: Testcontainers (Go, Node, Java, .NET, Rust đều có) gọi Docker chạy <code>postgres:16-alpine</code>, chờ tới khi
          nhận kết nối, trả chuỗi kết nối với cổng ngẫu nhiên. Hoặc dùng <code>services:</code> của GitHub Actions.
        </li>
        <li>
          <b>Migration</b>: chạy đúng các file migration của production. Không dùng ORM tự sinh schema cho test.
        </li>
        <li>
          <b>Seed</b>: mỗi test tự chèn dữ liệu tối thiểu nó cần, bằng factory có giá trị mặc định.
        </li>
        <li>
          <b>Chạy test</b> repository/API thật, assert trên dữ liệu đọc lại từ DB.
        </li>
        <li>
          <b>Dọn</b>: theo một trong các chiến lược cô lập bên dưới. Container bị xoá khi suite xong (Ryuk dọn nếu tiến trình chết).
        </li>
      </ol>

      <h2>So sánh chiến lược cô lập dữ liệu</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Chi phí mỗi test</th>
            <th>Chạy song song</th>
            <th>Code tự commit / nhiều kết nối</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Dùng chung, không dọn</td>
            <td>0</td>
            <td>Flaky</td>
            <td>Được</td>
            <td>Test phụ thuộc thứ tự. Không dùng.</td>
          </tr>
          <tr>
            <td>Rollback transaction</td>
            <td>~1 ms</td>
            <td>Được, nhưng có thể chờ khoá UNIQUE</td>
            <td>Không</td>
            <td>Mặc định của <code>@Transactional</code> trong Spring test, <code>@DataJpaTest</code></td>
          </tr>
          <tr>
            <td>TRUNCATE sau mỗi test</td>
            <td>~10–30 ms</td>
            <td>Không (xoá dữ liệu worker khác, khoá ACCESS EXCLUSIVE)</td>
            <td>Được</td>
            <td>Nhớ <code>RESTART IDENTITY CASCADE</code></td>
          </tr>
          <tr>
            <td>DB/schema riêng mỗi worker</td>
            <td>~10–30 ms + ~150 ms/worker</td>
            <td>Được</td>
            <td>Được</td>
            <td>
              <code>CREATE DATABASE … TEMPLATE</code> hoặc <code>search_path</code> theo schema
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Bug chỉ lộ trên PostgreSQL thật</h2>
      <ul>
        <li>
          <b>So sánh chuỗi</b>: <code>LIKE</code> phân biệt hoa thường (SQLite thì không, với ASCII); collation quyết định thứ tự{' '}
          <code>ORDER BY name</code> và so sánh chữ có dấu.
        </li>
        <li>
          <b>Ràng buộc và mã lỗi</b>: UNIQUE, FOREIGN KEY, CHECK báo SQLSTATE (23505, 23503, 23514). Bắt lỗi theo mã, không theo chuỗi.{' '}
          <code>ON CONFLICT … DO UPDATE</code> có cú pháp riêng của Postgres.
        </li>
        <li>
          <b>Thời gian</b>: <code>timestamptz</code> lưu thời điểm tuyệt đối, hiển thị và cắt ngày theo <code>TimeZone</code> của session. Xem{' '}
          <a href="#/lesson/timestamps-timezone">Lưu thời gian & múi giờ</a>.
        </li>
        <li>
          <b>Khoá và đồng thời</b>: <code>SELECT … FOR UPDATE</code>, mức cô lập, deadlock chỉ tái hiện được với nhiều kết nối thật. Xem{' '}
          <a href="#/lesson/transactions-acid">Transaction & ACID</a>.
        </li>
        <li>
          <b>Kiểu đặc thù</b>: <code>jsonb</code> và toán tử <code>-&gt;&gt;</code>, <code>@&gt;</code>, mảng, <code>NULLS FIRST/LAST</code>{' '}
          (Postgres xếp NULL cuối khi ASC, SQLite xếp đầu).
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Dựng container cho từng test: 120 test × 3 s. Dựng một lần cho cả suite.</li>
        <li>Dùng H2/SQLite "chế độ tương thích Postgres" và tin rằng nó giống. Nó chỉ giống phần cú pháp phổ biến.</li>
        <li>Viết cứng <code>localhost:5432</code>: đụng Postgres có sẵn trên máy dev hoặc job CI khác. Đọc cổng từ container.</li>
        <li>Dùng phiên bản Postgres khác production (test 16, production 13): hàm, cú pháp, planner khác.</li>
        <li>Rollback transaction rồi tưởng đã test cả code tự commit, job nền, nhiều kết nối.</li>
        <li>Seed một file khổng lồ dùng chung: test phụ thuộc dữ liệu của nhau, sửa một dòng vỡ mười test.</li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`docker ps --filter label=org.testcontainers=true     # container do Testcontainers tạo
docker logs <id> | grep "ready to accept connections"
psql "$DATABASE_URL" -c "SHOW TimeZone; SELECT version();"
psql "$DATABASE_URL" -c "SELECT 'iPhone 15' LIKE '%iphone%', 'iPhone 15' ILIKE '%iphone%';"
go test ./... -run Integration -p 4          # Go: -p số package chạy song song
npx vitest run --pool=forks --poolOptions.forks.maxForks=4
./mvnw verify -Dit.test=ProductRepositoryIT   # Java: failsafe chạy *IT
dotnet test --filter Category=Integration
cargo test --test product_repo`}</code>
      </pre>
      <p>
        Môi trường Docker cho dev xem bài <a href="#/lesson/docker-container">Container</a>; pipeline CI đầy đủ xem bài{' '}
        <a href="#/lesson/cicd-deploy">CI/CD & deploy</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'integration-testing',
  section: 'eng',
  order: 853,
  level: 'Junior',
  title: 'Integration test với database thật',
  short: 'Integration test',
  summary:
    'Chạy test với PostgreSQL thật trong container: migration, dữ liệu mẫu, cô lập từng test, và những bug chỉ lộ ra khi gặp DB thật như ràng buộc, múi giờ, khoá.',
  code: [
    { name: 'test', lang: 'go', source: '', variants: TEST, caption: 'Integration test: một container Postgres cho cả suite, mỗi test một transaction' },
    { name: 'product_repo.sql', lang: 'sql', source: SQL, caption: '4 câu SQL có bug chỉ lộ trên Postgres, và câu dọn dữ liệu' },
    { name: 'ci.yml', lang: 'yaml', source: CI, caption: 'GitHub Actions: Postgres làm service container' },
  ],
  inputs: [
    {
      key: 'db',
      label: 'DB dùng khi test',
      type: 'select',
      options: [
        { value: 'postgres', label: 'PostgreSQL thật (container)' },
        { value: 'memory', label: 'In-memory giả lập (SQLite)' },
      ],
    },
    {
      key: 'isolation',
      label: 'Cách cô lập dữ liệu giữa các test',
      type: 'select',
      options: [
        { value: 'shared', label: 'Dùng chung, không dọn' },
        { value: 'rollback', label: 'Rollback transaction' },
        { value: 'truncate', label: 'TRUNCATE sau mỗi test' },
        { value: 'perworker', label: 'DB riêng mỗi worker' },
      ],
    },
    { key: 'parallel', label: 'Chạy song song 4 worker', type: 'toggle' },
  ],
  defaults: { db: 'postgres', isolation: 'rollback', parallel: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'PostgreSQL thật' },
    { tone: 'kernel', label: 'DB giả lập / đang chờ khoá / flaky' },
    { tone: 'ok', label: 'Xanh' },
    { tone: 'danger', label: 'Đỏ hoặc bug' },
  ],
};

export default lesson;
