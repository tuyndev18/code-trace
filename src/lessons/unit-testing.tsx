import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Dbl = 'stub' | 'fake' | 'mock';
type Scn = 'normal' | 'realclock' | 'overmock' | 'sqlbug' | 'noassert';
type RepoMode = Dbl | 'pg';
type TestSt = 'wait' | 'pass' | 'fail' | 'flaky';
type Spot = 'ts' | 'sr' | 'sc';
type Panel = 'rules' | 'double' | 'clock' | 'db' | 'mutation' | 'pyramid';

interface Row {
  name: string;
  st: TestSt;
  info: string;
}

interface S {
  testName: string;
  phase: 'none' | 'arrange' | 'act' | 'assert';
  repo: RepoMode;
  repoLine: string;
  clockReal: boolean;
  clockText: string;
  calc: { text: string; tone?: Tone }[];
  sutNote: string;
  want: string | null;
  got: string | null;
  verdict: 'none' | 'pass' | 'fail';
  pkt: { at: Spot; text: string; tone: Tone } | null;
  hl: string[];
  suiteTitle: string;
  suite: Row[];
  panel: Panel;
  stubHit: boolean;
  fakeHit: boolean;
  expects: { text: string; ok: boolean | null }[];
  calls: { text: string; ok: boolean | null }[];
  runs: { label: string; h: number; ok: boolean }[];
  dbHit: number;
  sqlFixed: boolean;
  cov: number;
  mutants: { text: string; st: 'wait' | 'killed' | 'survived' }[];
  status: string;
  statusTone: Tone;
}

const DBL_NAME: Record<RepoMode, string> = { stub: 'stub', fake: 'fake', mock: 'mock', pg: 'PostgreSQL' };
const DBL_SUB: Record<RepoMode, string> = {
  stub: 'stub: luôn trả 10',
  fake: 'fake: List trong RAM',
  mock: 'mock: trả 10 + ghi lại lời gọi',
  pg: 'bản thật: SQL trên PostgreSQL',
};

/* ---------------- Code ---------------- */

const SERVICE: CodeFile['variants'] = {
  go: {
    file: 'price_service.go',
    source: `// price_service.go
type DiscountRepo interface { «iface»
	PercentFor(ctx context.Context, userID int64) (int, error) «iface»
}
type Clock interface{ Now() time.Time } «iface»

type PriceService struct {
	repo  DiscountRepo
	clock Clock
}

// Phụ thuộc được tiêm từ ngoài: main truyền bản thật, test truyền double
func NewPriceService(r DiscountRepo, c Clock) *PriceService { return &PriceService{r, c} } «ctor»

func (s *PriceService) Quote(ctx context.Context, cart Cart, u User) (int64, error) { «quote»
	var total int64
	for _, it := range cart.Items { total += it.Price * int64(it.Qty) } «subtotal»
	pct, err := s.repo.PercentFor(ctx, u.ID) «repo»
	if err != nil { return 0, err }
	total = total * int64(100-pct) / 100 «repo»
	// bản flaky: h := time.Now().Hour()  → phụ thuộc giờ của máy chạy test «naive»
	h := s.clock.Now().Hour() «clock»
	if h >= 20 && h < 22 { total = total * 80 / 100 } // giờ vàng −20% «happy»
	return total, nil «total»
}

// Bản thật cho production: chạy PERCENT_FOR_SQL (discount.sql) trên PostgreSQL
func (r *PgDiscountRepo) PercentFor(ctx context.Context, userID int64) (int, error) { «sql»
	var pct int
	err := r.pool.QueryRow(ctx, percentForSQL, userID).Scan(&pct) «sql»
	if errors.Is(err, pgx.ErrNoRows) { return 0, nil }
	return pct, err
}
`,
  },
  node: {
    file: 'priceService.ts',
    source: `// priceService.ts
export interface DiscountRepo { «iface»
  percentFor(userId: number): Promise<number>; «iface»
}
export interface Clock { now(): Date } «iface»

export class PriceService {
  // Phụ thuộc được tiêm từ ngoài: app truyền bản thật, test truyền double
  constructor(private repo: DiscountRepo, private clock: Clock) {} «ctor»

  async quote(cart: Cart, user: User): Promise<number> { «quote»
    let total = cart.items.reduce((s, it) => s + it.price * it.qty, 0); «subtotal»
    const pct = await this.repo.percentFor(user.id); «repo»
    total = Math.round((total * (100 - pct)) / 100); «repo»
    // bản flaky: const h = new Date().getHours()  → phụ thuộc giờ của máy «naive»
    const h = this.clock.now().getHours(); «clock»
    if (h >= 20 && h < 22) total = Math.round(total * 0.8); // giờ vàng −20% «happy»
    return total; «total»
  }
}

// Bản thật cho production: chạy PERCENT_FOR_SQL (discount.sql) trên PostgreSQL
export class PgDiscountRepo implements DiscountRepo { «sql»
  constructor(private pool: Pool) {}
  async percentFor(userId: number) {
    const { rows } = await this.pool.query(PERCENT_FOR_SQL, [userId]); «sql»
    return rows[0]?.pct ?? 0;
  }
}
`,
  },
  java: {
    file: 'PriceService.java',
    source: `// PriceService.java
public interface DiscountRepo { int percentFor(long userId); } «iface»
// Clock: dùng java.time.Clock (systemDefaultZone() khi chạy, Clock.fixed() khi test) «iface»

@Service
public class PriceService {
    private final DiscountRepo repo;
    private final Clock clock;

    // Constructor injection: Spring truyền bean thật, test truyền double
    public PriceService(DiscountRepo repo, Clock clock) { this.repo = repo; this.clock = clock; } «ctor»

    public long quote(Cart cart, User user) { «quote»
        long total = cart.items().stream().mapToLong(i -> i.price() * i.qty()).sum(); «subtotal»
        int pct = repo.percentFor(user.id()); «repo»
        total = total * (100 - pct) / 100; «repo»
        // bản flaky: int h = LocalTime.now().getHour(); → phụ thuộc giờ của máy «naive»
        int h = LocalTime.now(clock).getHour(); «clock»
        if (h >= 20 && h < 22) total = total * 80 / 100; // giờ vàng −20% «happy»
        return total; «total»
    }
}

// Bản thật cho production: chạy PERCENT_FOR_SQL (discount.sql) trên PostgreSQL
@Repository
class JdbcDiscountRepo implements DiscountRepo { «sql»
    private final JdbcTemplate jdbc;
    JdbcDiscountRepo(JdbcTemplate jdbc) { this.jdbc = jdbc; }
    public int percentFor(long userId) {
        return jdbc.query(PERCENT_FOR_SQL, rs -> rs.next() ? rs.getInt("pct") : 0, userId); «sql»
    }
}
`,
  },
  csharp: {
    file: 'PriceService.cs',
    source: `// PriceService.cs
public interface IDiscountRepo { Task<int> PercentForAsync(long userId); } «iface»
// Clock: TimeProvider có sẵn từ .NET 8 (TimeProvider.System / FakeTimeProvider) «iface»

// Primary constructor: DI container truyền bản thật, test truyền double «ctor»
public class PriceService(IDiscountRepo repo, TimeProvider clock) «ctor»
{
    public async Task<long> QuoteAsync(Cart cart, User user) «quote»
    {
        long total = cart.Items.Sum(i => i.Price * i.Qty); «subtotal»
        int pct = await repo.PercentForAsync(user.Id); «repo»
        total = total * (100 - pct) / 100; «repo»
        // bản flaky: var h = DateTime.Now.Hour; → phụ thuộc giờ của máy «naive»
        var h = clock.GetLocalNow().Hour; «clock»
        if (h >= 20 && h < 22) total = total * 80 / 100; // giờ vàng −20% «happy»
        return total; «total»
    }
}

// Bản thật cho production: chạy PercentForSql (discount.sql) trên PostgreSQL
public class PgDiscountRepo(NpgsqlDataSource db) : IDiscountRepo «sql»
{
    public async Task<int> PercentForAsync(long userId)
    {
        await using var cmd = db.CreateCommand(PercentForSql); «sql»
        cmd.Parameters.AddWithValue(userId);
        return (int?)await cmd.ExecuteScalarAsync() ?? 0; «sql»
    }
}
`,
  },
  rust: {
    file: 'price_service.rs',
    source: `// price_service.rs
#[async_trait]
pub trait DiscountRepo: Send + Sync { «iface»
    async fn percent_for(&self, user_id: i64) -> anyhow::Result<i64>; «iface»
}
pub trait Clock: Send + Sync { fn now(&self) -> DateTime<Local>; } «iface»

pub struct PriceService<R: DiscountRepo, C: Clock> { repo: R, clock: C }

impl<R: DiscountRepo, C: Clock> PriceService<R, C> {
    // Phụ thuộc tiêm qua generic: main truyền bản thật, test truyền double
    pub fn new(repo: R, clock: C) -> Self { Self { repo, clock } } «ctor»

    pub async fn quote(&self, cart: &Cart, user: &User) -> anyhow::Result<i64> { «quote»
        let mut total: i64 = cart.items.iter().map(|i| i.price * i.qty).sum(); «subtotal»
        let pct = self.repo.percent_for(user.id).await?; «repo»
        total = total * (100 - pct) / 100; «repo»
        // bản flaky: let h = Local::now().hour(); → phụ thuộc giờ của máy «naive»
        let h = self.clock.now().hour(); «clock»
        if (20..22).contains(&h) { total = total * 80 / 100; } // giờ vàng −20% «happy»
        Ok(total) «total»
    }
}

// Bản thật cho production: chạy PERCENT_FOR_SQL (discount.sql) trên PostgreSQL
pub struct PgDiscountRepo { pool: PgPool } «sql»
#[async_trait]
impl DiscountRepo for PgDiscountRepo {
    async fn percent_for(&self, user_id: i64) -> anyhow::Result<i64> {
        let pct: Option<i32> = sqlx::query_scalar(PERCENT_FOR_SQL).bind(user_id).fetch_optional(&self.pool).await?; «sql»
        Ok(pct.unwrap_or(0) as i64)
    }
}
`,
  },
};

const TEST: CodeFile['variants'] = {
  go: {
    file: 'price_service_test.go',
    source: `// price_service_test.go
type stubRepo struct{ pct int } // stub: luôn trả giá trị cố định, không nhìn tham số «stub»
func (s stubRepo) PercentFor(context.Context, int64) (int, error) { return s.pct, nil } «stub»
type fakeRepo struct{ rows []Discount } // fake: "DB" trong RAM, có logic lọc thật «fake»
func (f *fakeRepo) PercentFor(_ context.Context, id int64) (int, error) { «fake»
	for _, d := range f.rows { if d.UserID == id && d.ValidUntil.After(time.Now()) { return d.Pct, nil } } «fake»
	return 0, nil «fake»
}
type fixedClock struct{ t time.Time } «clock»
func (c fixedClock) Now() time.Time { return c.t } «clock»

func TestQuote(t *testing.T) {
	cases := []struct{ name string; hour int; want int64 }{ «table»
		{"VIP 21h giờ vàng", 21, 360_000}, {"VIP 9h sáng", 9, 450_000}, «table»
		{"biên 20:00", 20, 360_000}, {"biên 22:00", 22, 450_000}, «table»
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			at := time.Date(2026, 11, 30, tc.hour, 0, 0, 0, time.Local) «arrange,clock»
			svc := NewPriceService(stubRepo{pct: 10}, fixedClock{at}) «arrange»
			got, err := svc.Quote(context.Background(), cart500k, vip7) «act»
			if err != nil || got != tc.want { t.Fatalf("Quote = %d, want %d", got, tc.want) } «assert»
		})
	}
}
func TestQuoteCallsRepo(t *testing.T) { // mock (gomock) «mock»
	ctrl := gomock.NewController(t) // cuối test tự verify mọi EXPECT «mock,verify»
	repo := NewMockDiscountRepo(ctrl) «mock»
	repo.EXPECT().PercentFor(gomock.Any(), int64(7)).Return(10, nil).Times(1) «mock,verify»
	// ✗ đừng: gomock.InOrder(repoCall, clockCall) khoá cả thứ tự gọi nội bộ «overmock»
	NewPriceService(repo, fixedClock{at21}).Quote(context.Background(), cart500k, vip7)
}
`,
  },
  node: {
    file: 'priceService.test.ts',
    source: `// priceService.test.ts (Vitest)
const stubRepo = (pct: number): DiscountRepo => ({ percentFor: async () => pct }); // stub «stub»
class FakeRepo implements DiscountRepo { // fake: "DB" trong RAM, có logic lọc thật «fake»
  constructor(private rows: Discount[]) {} «fake»
  async percentFor(id: number) { «fake»
    return this.rows.find((d) => d.userId === id && d.validUntil > new Date())?.pct ?? 0; «fake»
  }
}
const fixedClock = (h: number): Clock => ({ now: () => new Date(2026, 10, 30, h, 0) }); «clock»

describe('PriceService.quote', () => {
  it.each([ «table»
    ['VIP 21h giờ vàng', 21, 360_000], ['VIP 9h sáng', 9, 450_000], «table»
    ['biên 20:00', 20, 360_000], ['biên 22:00', 22, 450_000], «table»
  ])('%s', async (_name, hour, want) => {
    const svc = new PriceService(stubRepo(10), fixedClock(hour)); «arrange,clock»
    const got = await svc.quote(cart500k, vip7); «act»
    expect(got).toBe(want); «assert»
  });

  it('gọi repo đúng user (mock)', async () => { «mock»
    const repo = { percentFor: vi.fn().mockResolvedValue(10) }; // ghi lại mọi lời gọi «mock»
    await new PriceService(repo, fixedClock(21)).quote(cart500k, vip7);
    expect(repo.percentFor).toHaveBeenCalledOnce(); «verify»
    expect(repo.percentFor).toHaveBeenCalledWith(7); «verify»
    // ✗ đừng: so invocationCallOrder của repo và clock: khoá thứ tự gọi nội bộ «overmock»
  });
});
`,
  },
  java: {
    file: 'PriceServiceTest.java',
    source: `// PriceServiceTest.java (JUnit 5 + Mockito)
class PriceServiceTest {
    DiscountRepo stub = userId -> 10; // stub: lambda luôn trả 10, không nhìn tham số «stub»
    static class FakeRepo implements DiscountRepo { // fake: "DB" trong RAM, có logic lọc thật «fake»
        final List<Discount> rows = new ArrayList<>(); «fake»
        public int percentFor(long id) { «fake»
            return rows.stream().filter(d -> d.userId() == id && d.validUntil().isAfter(Instant.now())) «fake»
                       .mapToInt(Discount::pct).findFirst().orElse(0); «fake»
        }
    }
    static Clock at(int h) { «clock»
        return Clock.fixed(Instant.parse("2026-11-30T%02d:00:00Z".formatted(h)), ZoneOffset.UTC); «clock»
    }

    @ParameterizedTest «table»
    @CsvSource({"21, 360000", "9, 450000", "20, 360000", "22, 450000"}) «table»
    void quote(int hour, long want) {
        var svc = new PriceService(stub, at(hour)); «arrange,clock»
        long got = svc.quote(CART_500K, VIP_7); «act»
        assertEquals(want, got); «assert»
    }

    @Test
    void callsRepoForUser() { «mock»
        DiscountRepo repo = mock(DiscountRepo.class); // ghi lại mọi lời gọi «mock»
        when(repo.percentFor(7L)).thenReturn(10); «mock»
        new PriceService(repo, at(21)).quote(CART_500K, VIP_7);
        verify(repo, times(1)).percentFor(7L); «verify»
        // ✗ đừng: inOrder(repo, ...) + verifyNoMoreInteractions(repo): khoá chi tiết nội bộ «overmock»
    }
}
`,
  },
  csharp: {
    file: 'PriceServiceTests.cs',
    source: `// PriceServiceTests.cs (xUnit + NSubstitute)
public class PriceServiceTests
{
    class StubRepo(int pct) : IDiscountRepo { public Task<int> PercentForAsync(long _) => Task.FromResult(pct); } // stub «stub»
    class FakeRepo : IDiscountRepo // fake: "DB" trong RAM, có logic lọc thật «fake»
    {
        public List<Discount> Rows { get; } = new(); «fake»
        public Task<int> PercentForAsync(long id) => Task.FromResult( «fake»
            Rows.FirstOrDefault(d => d.UserId == id && d.ValidUntil > DateTimeOffset.UtcNow)?.Pct ?? 0); «fake»
    }
    // FakeTimeProvider (Microsoft.Extensions.TimeProvider.Testing): giờ cố định, múi UTC «clock»
    static TimeProvider At(int h) => new FakeTimeProvider(new DateTimeOffset(2026, 11, 30, h, 0, 0, TimeSpan.Zero)); «clock»

    [Theory] «table»
    [InlineData(21, 360_000L), InlineData(9, 450_000L), InlineData(20, 360_000L), InlineData(22, 450_000L)] «table»
    public async Task Quote(int hour, long want)
    {
        var svc = new PriceService(new StubRepo(10), At(hour)); «arrange,clock»
        var got = await svc.QuoteAsync(Cart500k, Vip7); «act»
        Assert.Equal(want, got); «assert»
    }

    [Fact]
    public async Task CallsRepoForUser() «mock»
    {
        var repo = Substitute.For<IDiscountRepo>(); // ghi lại mọi lời gọi «mock»
        repo.PercentForAsync(7).Returns(10); «mock»
        await new PriceService(repo, At(21)).QuoteAsync(Cart500k, Vip7);
        await repo.Received(1).PercentForAsync(7); «verify»
        // ✗ đừng: Received.InOrder(...) giữa repo và clock: khoá chi tiết nội bộ «overmock»
    }
}
`,
  },
  rust: {
    file: 'price_service_test.rs',
    source: `// tests trong price_service.rs (#[cfg(test)] + mockall)
struct StubRepo(i64); // stub: luôn trả giá trị cố định «stub»
#[async_trait] impl DiscountRepo for StubRepo { async fn percent_for(&self, _: i64) -> anyhow::Result<i64> { Ok(self.0) } } «stub»
struct FakeRepo { rows: Vec<Discount> } // fake: "DB" trong RAM, có logic lọc thật «fake»
#[async_trait] impl DiscountRepo for FakeRepo { «fake»
    async fn percent_for(&self, id: i64) -> anyhow::Result<i64> { «fake»
        Ok(self.rows.iter().find(|d| d.user_id == id && d.valid_until > Utc::now()).map_or(0, |d| d.pct)) «fake»
    }
}
struct FixedClock(DateTime<Local>); «clock»
impl Clock for FixedClock { fn now(&self) -> DateTime<Local> { self.0 } } «clock»
fn at(h: u32) -> FixedClock { FixedClock(Local.with_ymd_and_hms(2026, 11, 30, h, 0, 0).unwrap()) } «clock»

#[tokio::test]
async fn quote_theo_gio() {
    let cases = [("VIP 21h", 21, 360_000), ("VIP 9h", 9, 450_000), ("biên 20:00", 20, 360_000), ("biên 22:00", 22, 450_000)]; «table»
    for (name, hour, want) in cases { «table»
        let svc = PriceService::new(StubRepo(10), at(hour)); «arrange,clock»
        let got = svc.quote(&cart_500k(), &vip_7()).await.unwrap(); «act»
        assert_eq!(got, want, "{name}"); «assert»
    }
}

#[tokio::test]
async fn goi_repo_dung_user() { // mock (mockall) «mock»
    let mut repo = MockDiscountRepo::new(); «mock»
    repo.expect_percent_for().with(eq(7)).times(1).returning(|_| Ok(10)); «mock,verify»
    PriceService::new(repo, at(21)).quote(&cart_500k(), &vip_7()).await.unwrap(); // drop → tự verify «verify»
    // ✗ đừng: mockall::Sequence ép thứ tự gọi giữa repo và clock: khoá chi tiết nội bộ «overmock»
}
`,
  },
};

const SQL = `-- migrations/001_discounts.sql
CREATE TABLE discounts (
  id          bigserial   PRIMARY KEY,
  user_id     bigint      NOT NULL,
  pct         int         NOT NULL CHECK (pct BETWEEN 0 AND 100),
  valid_until timestamptz NOT NULL
);

-- PERCENT_FOR_SQL, bản có bug: dấu so sánh bị ngược
SELECT pct FROM discounts
WHERE user_id = $1 AND valid_until < now()
LIMIT 1;

-- Bản đúng: mã còn hạn, nhiều mã thì lấy mức cao nhất
SELECT pct FROM discounts
WHERE user_id = $1 AND valid_until > now()
ORDER BY pct DESC
LIMIT 1;
`;

/* ---------------- Kịch bản ---------------- */

const MUTANTS = ['h >= 20  →  h > 20', 'h < 22  →  h <= 22', '* 80 / 100  →  * 100 / 100', '100 - pct  →  100 + pct'];

function build(inputs: Record<string, unknown>) {
  const dbl = (['stub', 'fake', 'mock'].includes(String(inputs.double)) ? String(inputs.double) : 'stub') as Dbl;
  const scn = (['normal', 'realclock', 'overmock', 'sqlbug', 'noassert'].includes(String(inputs.scenario))
    ? String(inputs.scenario)
    : 'normal') as Scn;
  const real = scn === 'realclock';
  const t0 = real ? '21:07' : '21:00';

  const r = recorder<S>({
    testName: 'quote: VIP mua lúc 21h',
    phase: 'none',
    repo: 'pg',
    repoLine: 'SELECT … FROM discounts',
    clockReal: true,
    clockText: '21:07',
    calc: [],
    sutNote: '',
    want: null,
    got: null,
    verdict: 'none',
    pkt: null,
    hl: [],
    suiteTitle: 'Kết quả chạy test',
    suite: [],
    panel: 'rules',
    stubHit: false,
    fakeHit: false,
    expects: [],
    calls: [],
    runs: [],
    dbHit: -1,
    sqlFixed: false,
    cov: 0,
    mutants: [],
    status: 'PriceService.quote(): tính giá giỏ hàng cho người dùng',
    statusTone: 'muted',
  });

  /* ---- 1. Đối tượng cần test ---- */
  r.step({
    title: 'Hàm cần test: PriceService.quote()',
    note: (
      <>
        <p>
          <code>quote(cart, user)</code> tính tiền một giỏ hàng: tạm tính <b>500.000đ</b> (tai nghe 300.000 + 2 ốp lưng × 100.000), trừ
          mức giảm của thành viên VIP (<b>10%</b>, lưu trong bảng <code>discounts</code>), rồi nếu đang trong <b>giờ vàng 20:00–21:59</b>{' '}
          thì giảm thêm 20%.
        </p>
        <p>
          <b>Unit test</b> kiểm một đơn vị logic như hàm này, chạy trong vài mili giây, không cần mạng, database hay đồng hồ thật. Vấn đề:
          kết quả của <code>quote</code> phụ thuộc hai thứ nằm ngoài nó: dữ liệu trong PostgreSQL và <b>giờ hiện tại</b>. Gọi thẳng bản
          thật thì test vừa chậm (phải bật DB, nạp dữ liệu), vừa cho kết quả khác nhau tuỳ lúc chạy.
        </p>
      </>
    ),
    code: 'service:@quote',
    log: log.app('PriceService.quote(cart=500.000, user=7 VIP)'),
  });

  /* ---- 2. Interface + DI ---- */
  r.step(
    {
      title: 'Phụ thuộc là interface, tiêm qua constructor',
      note: (
        <>
          <p>
            <code>PriceService</code> không tự tạo kết nối DB và không tự gọi <code>time.Now()</code>. Nó nhận hai{' '}
            <b>interface</b> qua constructor: <code>DiscountRepo</code> (hỏi % giảm) và <code>Clock</code> (hỏi giờ). Khi chạy thật, hàm{' '}
            <code>main</code> hoặc DI container truyền <code>PgDiscountRepo</code> và đồng hồ hệ thống. Khi test, ta truyền bản thay thế.
          </p>
          <p>
            Chỗ cho phép thay bản cài đặt mà không sửa code gọi gọi là <b>seam</b> (đường nối). Không có seam thì không unit test được, chỉ
            còn cách dựng cả DB. Cách tổ chức tầng và tiêm phụ thuộc xem bài{' '}
            <a href="#/lesson/layered-architecture">Controller, service, repository & DI</a>.
          </p>
        </>
      ),
      code: 'service:@iface,@ctor',
      log: log.os('wire: PriceService(repo=PgDiscountRepo, clock=SystemClock)'),
    },
    (s) => {
      s.hl = ['repo', 'clock'];
      s.status = 'Hai phụ thuộc ngoài tầm kiểm soát: dữ liệu DB và giờ hiện tại';
    },
  );

  /* ---- 3. Arrange: repo double ---- */
  const dblNote: Record<Dbl, ReactNode> = {
    stub: (
      <>
        <p>
          <b>Stub</b> là bản thay thế đơn giản nhất: một hàm luôn trả <b>10</b>, bất kể hỏi cho user nào. Không có logic, không ghi lại
          gì. Dùng stub khi SUT (system under test, ở đây là <code>PriceService</code>) chỉ cần <i>một giá trị đầu vào</i> từ phụ thuộc.
        </p>
        <p>
          Hệ quả: stub không phát hiện được việc service hỏi nhầm user. Gọi <code>percentFor(999)</code> vẫn nhận 10. Nếu điều đó quan
          trọng, cần fake (có dữ liệu theo user) hoặc mock (kiểm tham số).
        </p>
      </>
    ),
    fake: (
      <>
        <p>
          <b>Fake</b> là một bản cài đặt <i>chạy được thật</i> nhưng gọn: lưu danh sách mã giảm giá trong RAM, lọc theo{' '}
          <code>user_id</code> và còn hạn giống như repo thật. Test nạp 3 dòng dữ liệu: user 7 có mã 10% còn hạn và mã 30% đã hết hạn, user 8
          có 5%.
        </p>
        <p>
          Fake dùng lại được cho hàng trăm test, và hỏi nhầm user sẽ ra số khác. Cái giá: fake là code, có thể <b>lệch</b> khỏi hành vi của
          SQL thật. Nhiều đội viết thêm một bộ "contract test" chạy chung cho fake và repo thật để giữ hai bên khớp nhau.
        </p>
      </>
    ),
    mock: (
      <>
        <p>
          <b>Mock</b> vừa trả giá trị đã cài sẵn (10), vừa <b>ghi lại mọi lời gọi</b>. Cuối test, thư viện mock (gomock, vi.fn, Mockito,
          NSubstitute, mockall) kiểm tra kỳ vọng: <code>percentFor</code> được gọi đúng 1 lần với user 7.
        </p>
        <p>
          Stub và fake giúp kiểm <b>kết quả</b> (state). Mock kiểm <b>tương tác</b> (behavior): ai gọi ai, với tham số gì. Tương tác chỉ
          đáng kiểm khi chính nó là kết quả, ví dụ "đã trừ tiền một lần", "đã gửi email".
        </p>
      </>
    ),
  };
  r.step(
    {
      title: `Arrange (1): thay DiscountRepo bằng ${dbl}`,
      note: dblNote[dbl],
      code: `test:@${dbl}`,
      log: log.app(
        dbl === 'stub'
          ? 'repo = stubRepo{pct: 10}'
          : dbl === 'fake'
            ? 'repo = fakeRepo{rows: [(7,10%,31/12), (7,30%,01/10), (8,5%,31/12)]}'
            : 'repo = mock(DiscountRepo); expect percentFor(7) ×1 → 10',
      ),
    },
    (s) => {
      s.phase = 'arrange';
      s.repo = dbl;
      s.repoLine = dbl === 'stub' ? 'percentFor(*) → 10' : dbl === 'fake' ? '3 dòng trong RAM' : 'expect percentFor(7) ×1';
      s.hl = ['test', 'repo'];
      s.panel = 'double';
      if (dbl === 'mock') s.expects = [{ text: 'percentFor(7) đúng 1 lần', ok: null }];
      s.status = `Test double cho DiscountRepo: ${dbl}`;
      s.statusTone = 'app';
    },
  );

  /* ---- 4. Arrange: clock ---- */
  r.step(
    {
      title: real ? 'Arrange (2): …quên tiêm Clock, dùng giờ thật' : 'Arrange (2): đồng hồ cố định 21:00',
      note: real ? (
        <>
          <p>
            Bản test này viết trước khi có <code>Clock</code>: service gọi thẳng giờ hệ thống (dòng đang tô). Người viết test chạy thử lúc{' '}
            <b>21:07 tối</b> trên laptop, thấy giá 360.000, liền ghi kỳ vọng 360.000.
          </p>
          <p>
            Test đang ngầm phụ thuộc một đầu vào không ai điều khiển: <i>giờ của máy lúc chạy</i>. Hôm nay đúng là giờ vàng, nên chưa ai
            thấy gì.
          </p>
        </>
      ) : (
        <>
          <p>
            Thay vì hỏi giờ thật, test truyền một <b>FixedClock</b> luôn trả 30/11/2026 21:00. Đây cũng là một stub, cho thời gian. Java có
            sẵn <code>Clock.fixed()</code>, .NET 8 có <code>FakeTimeProvider</code>; Go, Node, Rust tự viết một interface 1 hàm.
          </p>
          <p>
            Nhờ vậy test chạy lúc 3 giờ sáng hay trên CI múi giờ UTC đều cho cùng một kết quả. Mọi thứ <b>không tất định</b> (giờ, số ngẫu
            nhiên, UUID, biến môi trường) nên được đưa vào như một phụ thuộc.
          </p>
        </>
      ),
      code: real ? 'service:@naive' : 'test:@clock',
      log: real ? log.warn('clock = hệ thống (máy dev, 21:07 ICT)') : log.app('clock = FixedClock(2026-11-30 21:00)'),
    },
    (s) => {
      s.clockReal = real;
      s.clockText = t0;
      s.hl = ['test', 'clock'];
      s.status = real ? 'Clock: giờ thật của máy chạy test (21:07)' : 'Clock: FixedClock, luôn là 21:00';
      s.statusTone = real ? 'kernel' : 'app';
    },
  );

  /* ---- 5. Arrange: input + expected ---- */
  r.step(
    {
      title: 'Arrange (3): dữ liệu vào và kết quả mong đợi',
      note: (
        <>
          <p>
            Giỏ 500.000đ, user 7 là VIP. Kết quả mong đợi tính <b>bằng tay từ đặc tả</b>: 500.000 × 0,9 = 450.000, giờ vàng × 0,8 ={' '}
            <b>360.000</b>.
          </p>
          <p>
            Đừng tính kỳ vọng bằng cách chép lại công thức trong code (<code>want := total*(100-pct)/100*80/100</code>): nếu công thức sai,
            test sai y hệt và vẫn xanh. Con số cụ thể, viết thẳng trong test, là thứ dễ đọc và dễ bắt lỗi nhất.
          </p>
        </>
      ),
      code: 'test:@arrange',
      log: log.app('cart=[tai nghe 300.000×1, ốp lưng 100.000×2], user=7, want=360.000'),
    },
    (s) => {
      s.want = '360.000';
      s.hl = ['test'];
      s.status = 'Arrange xong: double, đồng hồ, dữ liệu, kỳ vọng';
    },
  );

  /* ---- 6. Act ---- */
  r.step(
    {
      title: 'Act: gọi quote() đúng một lần',
      note: (
        <p>
          Phần <b>Act</b> nên chỉ có một dòng: gọi đúng hành vi đang test. Test gọi nhiều hành vi nối nhau thì khi đỏ khó biết bước nào hỏng.
          Mẫu <b>Arrange – Act – Assert</b> (hay Given – When – Then) giúp ai đọc test cũng thấy ngay: chuẩn bị gì, làm gì, mong gì.
        </p>
      ),
      code: 'test:@act',
      log: log.app('→ svc.Quote(ctx, cart500k, vip7)'),
    },
    (s) => {
      s.phase = 'act';
      s.pkt = { at: 'ts', text: 'quote()', tone: 'app' };
      s.hl = ['sut'];
      s.status = 'Act: test gọi PriceService.quote()';
    },
  );

  /* ---- 7. Subtotal ---- */
  r.step(
    {
      title: 'Service cộng tạm tính: 500.000',
      note: (
        <p>
          Code thật của <code>PriceService</code> chạy, không có gì bị giả. Test double chỉ thay <i>phụ thuộc</i>, còn logic cần kiểm (cộng
          tiền, trừ %, giờ vàng) là code production. Tiền lưu bằng số nguyên đồng (int64/long), không dùng float, để 0,1 + 0,2 không thành
          0,30000000000000004.
        </p>
      ),
      code: 'service:@subtotal',
      log: log.app('subtotal = 300.000 + 2×100.000 = 500.000'),
    },
    (s) => {
      s.pkt = null;
      s.calc = [{ text: 'tạm tính: 500.000' }];
    },
  );

  /* ---- 8. Repo call ---- */
  const repoCallNote: Record<Dbl, ReactNode> = {
    stub: (
      <p>
        Service gọi <code>percentFor(7)</code>. Stub không nhìn tham số, trả ngay 10. Không truy vấn, không mạng: lời gọi mất vài nano giây
        thay vì 1–3 ms tới PostgreSQL.
      </p>
    ),
    fake: (
      <p>
        Service gọi <code>percentFor(7)</code>. Fake duyệt danh sách trong RAM: dòng (7, 30%) đã hết hạn 01/10 bị bỏ, dòng (7, 10%) còn hạn
        tới 31/12 được chọn. Fake có logic thật, nên nếu service hỏi nhầm user 8 sẽ nhận 5 và test đỏ.
      </p>
    ),
    mock: (
      <p>
        Service gọi <code>percentFor(7)</code>. Mock trả 10 như đã cài, đồng thời <b>ghi lại</b> lời gọi này vào danh sách bên phải. Phần
        kiểm tra lời gọi diễn ra sau, ở bước verify.
      </p>
    ),
  };
  r.step(
    {
      title: `Gọi repo.percentFor(7): ${dbl} trả 10`,
      note: repoCallNote[dbl],
      code: 'service:@repo',
      log: [log.app('→ repo.PercentFor(ctx, 7)'), log.app(`← 10 (${dbl}, 0 I/O)`)],
    },
    (s) => {
      s.pkt = { at: 'sr', text: 'percentFor(7) → 10', tone: 'app' };
      s.hl = ['repo'];
      s.stubHit = true;
      s.fakeHit = true;
      if (dbl === 'mock') s.calls = [{ text: 'percentFor(7)', ok: null }];
      s.calc.push({ text: 'VIP −10% → 450.000' });
    },
  );

  /* ---- 9. Clock call ---- */
  r.step(
    {
      title: `Hỏi giờ: ${t0} → giờ vàng, giảm thêm 20%`,
      note: real ? (
        <p>
          Service đọc giờ hệ thống của laptop: 21:07, nằm trong khoảng 20:00–21:59, nên giảm thêm 20%: 450.000 × 0,8 = 360.000. Kết quả
          đúng, nhưng chỉ đúng <i>vì lúc này là buổi tối</i>.
        </p>
      ) : (
        <p>
          Service hỏi <code>clock.Now()</code> và nhận 21:00 cố định. Điều kiện <code>h &gt;= 20 &amp;&amp; h &lt; 22</code> đúng, giảm
          thêm 20%: 450.000 × 0,8 = 360.000. Khoảng là nửa mở [20:00, 22:00): 20:00 được giảm, 22:00 thì không. Biên kiểu này là chỗ bug
          hay nấp nhất.
        </p>
      ),
      code: real ? 'service:@naive,@happy' : 'service:@clock,@happy',
      log: log.app(`clock.Now() = ${t0} → happy hour`),
    },
    (s) => {
      s.pkt = { at: 'sc', text: `now() → ${t0}`, tone: real ? 'kernel' : 'app' };
      s.hl = ['clock'];
      s.calc.push({ text: `${t0} giờ vàng −20% → 360.000` });
    },
  );

  /* ---- 10. Return ---- */
  r.step(
    {
      title: 'quote() trả 360.000',
      note: (
        <p>
          Toàn bộ lời gọi diễn ra trong bộ nhớ: không socket, không file, không chờ. Một unit test như vậy chạy khoảng <b>0,1–2 ms</b>, nên
          một dự án có 2.000 unit test vẫn chạy xong trong vài giây và có thể chạy mỗi lần lưu file.
        </p>
      ),
      code: 'service:@total',
      log: log.app('← 360.000'),
    },
    (s) => {
      s.pkt = { at: 'ts', text: '← 360.000', tone: 'ok' };
      s.got = '360.000';
      s.calc[s.calc.length - 1].tone = 'ok';
      s.hl = ['test'];
    },
  );

  /* ---- 11. Assert ---- */
  r.step(
    {
      title: 'Assert: 360.000 == 360.000 → xanh',
      note: (
        <>
          <p>
            Phần <b>Assert</b> so kết quả thực tế với kỳ vọng. Khi đỏ, thông báo phải đủ để sửa mà không cần debug:{' '}
            <code>Quote = 450000, want 360000</code> tốt hơn nhiều so với <code>expected true but was false</code>.
          </p>
          <p>Một test tốt chỉ đỏ vì một lý do: hành vi mà tên test mô tả bị sai.</p>
        </>
      ),
      code: 'test:@assert',
      log: log.ok('✓ quote: VIP mua lúc 21h (1 ms)'),
    },
    (s) => {
      s.pkt = null;
      s.phase = 'assert';
      s.verdict = 'pass';
      s.hl = ['test'];
      s.suite = [{ name: 'quote: VIP mua lúc 21h', st: 'pass', info: '1 ms' }];
      s.status = real ? 'Xanh trên máy dev lúc 21:07' : 'Test xanh: 1 passed';
      s.statusTone = 'ok';
      if (real) s.runs = [{ label: '21:07', h: 21.1, ok: true }];
    },
  );

  /* ---- 12. Mock verify ---- */
  if (dbl === 'mock')
    r.step(
      {
        title: 'Verify: mock kiểm lời gọi đã ghi',
        note: (
          <>
            <p>
              Sau Assert, mock đối chiếu danh sách lời gọi với kỳ vọng: <code>percentFor(7)</code> đúng 1 lần, khớp. Nếu service quên gọi
              repo, gọi 2 lần, hay gọi với user 8, test đỏ kèm thông báo kiểu{' '}
              <code>Wanted 1 time but was 2</code>.
            </p>
            <p>
              Kỳ vọng ở đây hợp lý: user đúng là một phần của hành vi. Nhưng mỗi dòng verify là một ràng buộc lên <i>cách</i> code chạy.
              Ràng buộc càng chi tiết, refactor càng dễ làm test vỡ dù hành vi không đổi.
            </p>
          </>
        ),
        code: 'test:@verify',
        log: log.ok('verify: percentFor(7) called 1 time ✓'),
      },
      (s) => {
        s.expects = [{ text: 'percentFor(7) đúng 1 lần', ok: true }];
        s.calls = [{ text: 'percentFor(7)', ok: true }];
        s.hl = ['test', 'repo'];
      },
    );

  /* ---- 13. Phá code thử ---- */
  r.step(
    {
      title: 'Kiểm tra ngược: cố tình phá code, test phải đỏ',
      note: (
        <>
          <p>
            Một test chưa từng đỏ có thể chẳng kiểm gì cả. Sau khi viết test, thử phá code: đổi <code>* 80</code> thành <code>* 90</code>{' '}
            (giờ vàng chỉ giảm 10%). Giá thành 450.000 × 0,9 = <b>405.000</b>, test đỏ với thông báo{' '}
            <code>Quote = 405000, want 360000</code>. Hoàn tác, test xanh lại.
          </p>
          <p>
            Đây là nhịp của TDD: <b>red → green → refactor</b>. Viết test trước, thấy nó đỏ, viết code cho xanh, rồi dọn code trong khi test
            canh chừng.
          </p>
        </>
      ),
      code: 'service:@happy',
      log: [log.warn('✗ quote: VIP mua lúc 21h: Quote = 405000, want 360000'), log.ok('git checkout -- price_service.go → ✓ xanh lại')],
    },
    (s) => {
      s.calc = [{ text: 'tạm tính: 500.000' }, { text: 'VIP −10% → 450.000' }, { text: `${t0} giờ vàng −10% → 405.000`, tone: 'danger' }];
      s.sutNote = 'thử phá: * 90 thay vì * 80';
      s.got = '405.000';
      s.verdict = 'fail';
      s.hl = ['sut', 'test'];
      s.suite = [{ name: 'quote: VIP mua lúc 21h', st: 'fail', info: '405.000 ≠ 360.000' }];
      s.status = 'Test bắt được code sai: nó thật sự kiểm tra một điều gì đó';
      s.statusTone = 'danger';
    },
  );
  const restore = (s: S) => {
    s.calc = [{ text: 'tạm tính: 500.000' }, { text: 'VIP −10% → 450.000' }, { text: `${t0} giờ vàng −20% → 360.000`, tone: 'ok' }];
    s.sutNote = '';
    s.got = '360.000';
    s.verdict = 'pass';
  };

  /* ---- Kịch bản ---- */
  if (scn === 'normal') {
    r.step(
      {
        title: 'Table-driven: thêm 3 case quanh biên giờ vàng',
        note: (
          <>
            <p>
              Một case chưa đủ. Ta liệt kê các cặp (giờ, kỳ vọng) thành bảng: 21h → 360.000, 9h → 450.000, và hai <b>case biên</b>: 20:00 →
              360.000, 22:00 → 450.000. Viết <code>&lt;=</code> thay vì <code>&lt;</code> là bug kinh điển; chỉ case biên bắt được.
            </p>
            <p>
              Mỗi dòng thành một sub-test có tên riêng (<code>t.Run</code>, <code>it.each</code>, <code>@ParameterizedTest</code>,{' '}
              <code>[Theory]</code>), đỏ dòng nào biết ngay dòng đó.
            </p>
          </>
        ),
        code: 'test:@table',
        log: log.app('cases: 21h, 9h, 20:00, 22:00'),
      },
      (s) => {
        restore(s);
        s.panel = 'clock';
        s.suiteTitle = 'TestQuote (table-driven)';
        s.suite = [
          { name: 'VIP 21h giờ vàng → 360.000', st: 'pass', info: '1 ms' },
          { name: 'VIP 9h sáng → 450.000', st: 'wait', info: '' },
          { name: 'biên 20:00 → 360.000', st: 'wait', info: '' },
          { name: 'biên 22:00 → 450.000', st: 'wait', info: '' },
        ];
        s.runs = [{ label: '21', h: 21, ok: true }];
        s.status = 'Thêm case biên: 20:00 thuộc giờ vàng, 22:00 thì không';
        s.statusTone = 'app';
      },
    );
    r.step(
      {
        title: 'Chạy cả bảng: 4/4 xanh trong 3 ms',
        note: (
          <p>
            Mỗi case dựng service mới với <code>FixedClock</code> giờ tương ứng, không case nào dùng chung trạng thái với case khác, nên chạy
            song song hay đảo thứ tự vẫn cùng kết quả. Trên dải thời gian bên phải: 20h và 21h rơi vào vùng giờ vàng, 9h và 22h nằm ngoài.
          </p>
        ),
        code: 'test:@table,@assert',
        log: [log.ok('✓ VIP_9h_sáng  ✓ biên_20:00  ✓ biên_22:00'), log.ok('PASS  4 tests, 3 ms')],
      },
      (s) => {
        s.suite.forEach((x) => {
          x.st = 'pass';
          x.info = x.info || '1 ms';
        });
        s.runs = [
          { label: '21', h: 21, ok: true },
          { label: '9', h: 9, ok: true },
          { label: '20', h: 20, ok: true },
          { label: '22', h: 22, ok: true },
        ];
        s.status = '4 passed · 3 ms · không I/O';
        s.statusTone = 'ok';
      },
    );
    r.step(
      {
        title: 'Lỗi từ repo: double làm được điều DB thật khó làm',
        note: (
          <>
            <p>
              Thêm case: repo trả lỗi (mất kết nối DB). Với double chỉ cần một dòng: stub trả <code>error</code>, mock{' '}
              <code>thenThrow</code>. Muốn tái hiện lỗi này với DB thật phải tắt DB giữa chừng.
            </p>
            <p>
              Kỳ vọng: <code>quote</code> trả lỗi chứ không trả giá 500.000 như thể không có giảm giá. Nhánh lỗi là nơi bug sống lâu nhất vì ít
              khi chạy trên máy dev.
            </p>
          </>
        ),
        code: 'service:@repo',
        log: [log.warn('repo.PercentFor → error: connection refused'), log.ok('✓ repo lỗi → quote trả lỗi (0 ms)')],
      },
      (s) => {
        s.suite.push({ name: 'repo lỗi → quote trả lỗi', st: 'pass', info: '0 ms' });
        s.status = '5 passed: cả nhánh đúng lẫn nhánh lỗi';
      },
    );
    r.step(
      {
        title: 'Chạy 1.000 lần, xáo thứ tự: vẫn xanh',
        note: (
          <p>
            Test tốt là <b>tất định</b>: cùng code thì cùng kết quả, chạy bao nhiêu lần cũng vậy. Kiểm bằng{' '}
            <code>go test -count=1000 -shuffle=on -race</code>, <code>vitest --sequence.shuffle</code>, hay{' '}
            <code>@RepeatedTest(1000)</code>. 5.000 lần chạy mất chưa tới 2 giây vì không có I/O nào.
          </p>
        ),
        code: 'test:@table',
        log: log.ok('ok  shop/pricing  1.84s  (count=1000, shuffle=on)'),
      },
      (s) => {
        s.suite.forEach((x) => (x.info = '×1000'));
        s.status = '5.000 lần chạy, 0 lần đỏ: test tất định';
      },
    );
  }

  if (scn === 'realclock') {
    r.step(
      {
        title: 'CI chạy lúc 09:02 sáng hôm sau: đỏ',
        note: (
          <>
            <p>
              Sáng hôm sau, pipeline CI chạy cùng test, cùng code. Giờ của máy là 09:02, ngoài giờ vàng, nên <code>quote</code> trả 450.000.
              Kỳ vọng vẫn là 360.000: <b>đỏ</b>. Không ai đổi dòng code nào.
            </p>
            <p>
              Còn tệ hơn: runner của GitHub Actions dùng múi giờ <b>UTC</b>. 21:07 giờ Việt Nam là 14:07 UTC, nên dù CI chạy cùng lúc với
              laptop, test vẫn đỏ. "Trên máy em chạy được" thường bắt đầu từ đây.
            </p>
          </>
        ),
        code: 'service:@naive',
        log: [log.warn('--- FAIL: TestQuote (0.00s)'), log.warn('    Quote = 450000, want 360000')],
      },
      (s) => {
        s.clockText = '09:02';
        s.sutNote = '';
        s.calc = [{ text: 'tạm tính: 500.000' }, { text: 'VIP −10% → 450.000' }, { text: '09:02 ngoài giờ vàng', tone: 'danger' }];
        s.got = '450.000';
        s.verdict = 'fail';
        s.pkt = { at: 'sc', text: 'now() → 09:02', tone: 'danger' };
        s.panel = 'clock';
        s.runs.push({ label: '09:02', h: 9.03, ok: false });
        s.suite = [{ name: 'quote: VIP mua lúc 21h', st: 'fail', info: 'CI 09:02' }];
        s.hl = ['clock', 'test'];
        s.status = 'Cùng code, cùng test, khác giờ chạy → khác kết quả';
        s.statusTone = 'danger';
      },
    );
    r.step(
      {
        title: 'Flaky: xanh hay đỏ tuỳ giờ bấm chạy',
        note: (
          <>
            <p>
              Một tuần sau, lịch sử chạy của test này: 20:30 xanh, 23:15 đỏ, 14:07 UTC đỏ. Test như vậy gọi là <b>flaky</b>: kết quả không
              phụ thuộc code mà phụ thuộc may rủi.
            </p>
            <p>
              Tác hại lớn nhất không phải là một test hỏng, mà là thói quen "đỏ thì bấm chạy lại". Khi cả đội quen bỏ qua màu đỏ, một bug
              thật làm đỏ test cũng sẽ bị bỏ qua.
            </p>
          </>
        ),
        code: 'service:@naive',
        log: log.warn('TestQuote: 2 pass / 3 fail trong 5 lần chạy gần nhất → flaky'),
      },
      (s) => {
        s.pkt = null;
        s.runs.push({ label: '20:30', h: 20.5, ok: true }, { label: '23:15', h: 23.25, ok: false }, { label: '14:07', h: 14.1, ok: false });
        s.suite = [{ name: 'quote: VIP mua lúc 21h', st: 'flaky', info: '2/5 xanh' }];
        s.status = 'Flaky: 2/5 lần xanh. Đội bắt đầu "chạy lại cho xanh"';
      },
    );
    r.step(
      {
        title: 'Sửa: đưa Clock thành phụ thuộc',
        note: (
          <p>
            Service nhận <code>Clock</code> qua constructor. Production truyền đồng hồ hệ thống (<code>Clock.systemDefaultZone()</code>,{' '}
            <code>TimeProvider.System</code>, một struct gọi <code>time.Now()</code>). Đặt múi giờ một cách tường minh (vd{' '}
            <code>Asia/Ho_Chi_Minh</code>) thay vì để phụ thuộc múi giờ của máy chủ. Test truyền <code>FixedClock</code>. Thay đổi chỉ vài
            dòng, nhưng mọi test về giờ vàng giờ đây điều khiển được thời gian.
          </p>
        ),
        code: 'service:@ctor,@clock',
        log: log.app('PriceService(repo, clock) // clock tiêm từ ngoài'),
      },
      (s) => {
        s.clockReal = false;
        s.clockText = '21:00';
        s.calc = [];
        s.got = null;
        s.verdict = 'none';
        s.hl = ['clock', 'sut'];
        s.status = 'Clock thành interface: test được chọn giờ';
        s.statusTone = 'app';
      },
    );
    r.step(
      {
        title: 'FixedClock 21:00, 09:00, 20:00, 22:00: xanh ở mọi giờ chạy',
        note: (
          <p>
            Giờ test tự chọn giờ: 21h và 20h (biên) mong 360.000, 9h và 22h (biên) mong 450.000. Kỳ vọng 450.000 lúc 9h trước đây <i>không
            thể</i> viết được, trừ khi chờ tới sáng. Chạy suite lúc 3 giờ sáng trên runner UTC: vẫn 4/4 xanh.
          </p>
        ),
        code: 'test:@clock,@table',
        log: [log.ok('✓ 21h ✓ 9h ✓ 20:00 ✓ 22:00'), log.ok('PASS 4 tests (runner UTC, 03:12)')],
      },
      (s) => {
        s.suiteTitle = 'TestQuote với FixedClock';
        s.suite = [
          { name: 'VIP 21h giờ vàng → 360.000', st: 'pass', info: '1 ms' },
          { name: 'VIP 9h sáng → 450.000', st: 'pass', info: '1 ms' },
          { name: 'biên 20:00 → 360.000', st: 'pass', info: '0 ms' },
          { name: 'biên 22:00 → 450.000', st: 'pass', info: '0 ms' },
        ];
        s.runs = [
          { label: '21', h: 21, ok: true },
          { label: '9', h: 9, ok: true },
          { label: '20', h: 20, ok: true },
          { label: '22', h: 22, ok: true },
        ];
        s.calc = [{ text: 'tạm tính: 500.000' }, { text: 'VIP −10% → 450.000' }, { text: '21:00 giờ vàng −20% → 360.000', tone: 'ok' }];
        s.got = '360.000';
        s.verdict = 'pass';
        s.status = '4/4 xanh, chạy lúc nào, múi giờ nào cũng vậy';
        s.statusTone = 'ok';
      },
    );
  }

  if (scn === 'overmock') {
    const isMock = dbl === 'mock';
    r.step(
      {
        title: isMock ? 'Suite 12 test, test nào cũng verify thứ tự gọi' : `Suite 12 test, test nào cũng chỉ kiểm kết quả`,
        note: isMock ? (
          <>
            <p>
              Theo thời gian, suite có 12 test cho <code>PriceService</code>. Ai đó viết helper chung: mỗi test kiểm <i>thứ tự</i> "gọi repo
              trước, rồi mới hỏi giờ", <code>times(1)</code> cho từng phụ thuộc, và <code>verifyNoMoreInteractions</code>.
            </p>
            <p>
              Những dòng này không mô tả điều người dùng quan tâm (giá đúng), mà mô tả <b>cách cài đặt</b> bên trong. Đó là over-specification
              (kiểm quá chi tiết).
            </p>
          </>
        ) : (
          <p>
            Theo thời gian, suite có 12 test cho <code>PriceService</code>, tất cả dùng {dbl} cho repo và <code>FixedClock</code>. Mỗi test chỉ
            assert <b>giá trả về</b>, không quan tâm service gọi phụ thuộc theo thứ tự nào hay bao nhiêu lần.
          </p>
        ),
        code: isMock ? 'test:@overmock' : 'test:@assert',
        log: log.app(isMock ? 'helper: inOrder(repo, clock) + verifyNoMoreInteractions' : 'helper: assertEquals(want, got)'),
      },
      (s) => {
        restore(s);
        s.suiteTitle = 'PriceServiceTest · 12 test';
        s.suite = [
          { name: 'VIP 21h giờ vàng', st: 'pass', info: '' },
          { name: 'VIP 9h sáng', st: 'pass', info: '' },
          { name: 'không phải VIP', st: 'pass', info: '' },
          { name: 'biên 20:00 / 22:00', st: 'pass', info: '' },
          { name: '… 8 test khác', st: 'pass', info: '' },
        ];
        if (isMock) {
          s.expects = [
            { text: '1. percentFor(7) ×1', ok: null },
            { text: '2. now() ×1', ok: null },
            { text: '3. không gọi gì thêm', ok: null },
          ];
          s.calls = [];
        }
        s.status = '12/12 xanh trước khi refactor';
        s.statusTone = 'ok';
      },
    );
    r.step(
      {
        title: 'Refactor: hỏi giờ trước, gọi repo sau',
        note: (
          <>
            <p>
              Một đồng nghiệp đổi thứ tự trong <code>quote</code>: đọc giờ trước, rồi mới gọi repo, để sau này có thể bỏ qua truy vấn DB khi
              giỏ trống. Phép nhân có tính giao hoán: 500.000 × 0,8 × 0,9 vẫn là 360.000.
            </p>
            <p>
              Đây là refactor đúng nghĩa: <b>hành vi bên ngoài không đổi</b>, với mọi giỏ hàng, mọi user, mọi giờ, giá trả về y như cũ.
            </p>
          </>
        ),
        code: 'service:@clock,@repo',
        log: log.app('refactor(pricing): read clock before repo lookup'),
      },
      (s) => {
        s.sutNote = 'refactor: now() trước percentFor()';
        s.hl = ['sut'];
        s.calc = [{ text: 'tạm tính: 500.000' }, { text: '21:00 giờ vàng −20% → 400.000' }, { text: 'VIP −10% → 360.000', tone: 'ok' }];
        s.got = '360.000';
        s.status = 'Refactor: thứ tự gọi đổi, kết quả không đổi';
        s.statusTone = 'app';
      },
    );
    r.step(
      {
        title: isMock ? 'Chạy lại: 12/12 đỏ dù không có bug' : 'Chạy lại: 12/12 xanh',
        note: isMock ? (
          <>
            <p>
              Cả 12 test đỏ cùng lúc với thông báo kiểu <code>Verification in order failure: wanted repo.percentFor(7) before clock</code>.
              Không có bug nào: giá vẫn đúng 360.000. Test đỏ vì nó khoá chặt <i>cách</i> code chạy.
            </p>
            <p>
              Đây là <b>false positive</b>: test kêu mà không có lỗi. Người refactor phải sửa 12 test, lần sau họ ngại refactor, hoặc sửa test
              cho xanh mà không đọc kỹ, và test mất luôn giá trị bảo vệ.
            </p>
          </>
        ) : (
          <p>
            Cả 12 test xanh: chúng chỉ hỏi "giá có đúng không", và giá vẫn đúng. Refactor xong là commit được ngay. Test bám vào{' '}
            <b>hành vi</b> chứ không bám vào cách cài đặt là test cho phép bạn sửa code một cách tự tin.
          </p>
        ),
        code: isMock ? 'test:@overmock,@verify' : 'test:@assert',
        log: isMock
          ? [log.warn('✗ 12 failed: VerificationInOrderFailure'), log.warn('  wanted: repo.percentFor(7) → clock.instant(); actual: clock → repo')]
          : log.ok('✓ 12 passed (6 ms)'),
      },
      (s) => {
        s.suite.forEach((x) => {
          x.st = isMock ? 'fail' : 'pass';
          x.info = isMock ? 'sai thứ tự' : '✓';
        });
        if (isMock) {
          s.calls = [
            { text: '1. now()', ok: false },
            { text: '2. percentFor(7)', ok: false },
          ];
          s.expects = [
            { text: '1. percentFor(7) ×1', ok: false },
            { text: '2. now() ×1', ok: false },
            { text: '3. không gọi gì thêm', ok: true },
          ];
        }
        s.verdict = isMock ? 'fail' : 'pass';
        s.hl = ['test'];
        s.status = isMock ? '12/12 đỏ, 0 bug: test khoá chặt cách cài đặt' : '12/12 xanh: test chỉ phụ thuộc hành vi';
        s.statusTone = isMock ? 'danger' : 'ok';
      },
    );
    r.step(
      {
        title: isMock ? 'Sửa test: assert kết quả, chỉ verify cái đáng verify' : 'Khi nào mock mới là lựa chọn đúng',
        note: (
          <>
            {isMock && (
              <p>
                Bỏ <code>inOrder</code> và <code>verifyNoMoreInteractions</code>. Với phụ thuộc chỉ để <i>đọc</i> (repo, clock), dùng stub/fake
                và assert giá. Giữ verify cho lời gọi là <b>tác dụng phụ</b> mà người dùng thấy được.
              </p>
            )}
            <p>
              Mock đáng dùng khi phụ thuộc là <b>lối ra</b> của hệ thống và không trả về gì để assert: cổng thanh toán (<code>charge</code>{' '}
              đúng 1 lần, đúng 360.000), gửi email, publish event. Khi đó kiểm "đã gọi đúng tham số" chính là kiểm hành vi. Quy tắc gọn:{' '}
              <i>stub cho câu hỏi, mock cho mệnh lệnh</i>, và chỉ mock kiểu dữ liệu mình sở hữu, không mock thư viện bên thứ ba.
            </p>
          </>
        ),
        code: isMock ? 'test:@assert,@verify' : 'test:@mock,@verify',
        log: log.ok(isMock ? '✓ 12 passed sau khi bỏ inOrder' : 'verify(payment).charge(7, 360000) ×1 ✓'),
      },
      (s) => {
        s.panel = 'double';
        s.suite.forEach((x) => {
          x.st = 'pass';
          x.info = '✓';
        });
        s.verdict = 'pass';
        if (isMock) {
          s.expects = [{ text: 'payment.charge(7, 360.000) ×1', ok: true }];
          s.calls = [
            { text: 'now()', ok: null },
            { text: 'percentFor(7)', ok: null },
            { text: 'charge(7, 360.000)', ok: true },
          ];
        }
        s.status = 'Stub cho câu hỏi, mock cho mệnh lệnh';
        s.statusTone = 'ok';
      },
    );
  }

  if (scn === 'sqlbug') {
    r.step(
      {
        title: 'Repo thật chạy câu SQL này',
        note: (
          <>
            <p>
              Trong production, <code>PgDiscountRepo</code> chạy câu SQL bên trái. Có một bug: dấu so sánh bị gõ ngược,{' '}
              <code>valid_until &lt; now()</code>, nghĩa là "mã <b>đã hết hạn</b>". Bảng của user 7 có mã 10% còn hạn và mã 30% đã hết hạn
              từ 01/10.
            </p>
            <p>Câu hỏi: unit test vừa rồi có bắt được bug này không?</p>
          </>
        ),
        code: 'discount.sql:9-12',
        log: log.app('PgDiscountRepo: SELECT pct … valid_until < now() LIMIT 1'),
      },
      (s) => {
        restore(s);
        s.suite = [{ name: 'quote: VIP mua lúc 21h', st: 'pass', info: '1 ms' }];
        s.panel = 'db';
        s.hl = ['repo'];
        s.status = 'Bug nằm trong câu SQL của repo thật';
        s.statusTone = 'kernel';
      },
    );
    r.step(
      {
        title: 'Unit test vẫn xanh 100%',
        note: (
          <>
            <p>
              Không. Trong unit test, repo là <b>{dbl}</b>: câu SQL <i>không hề chạy</i>.{' '}
              {dbl === 'fake'
                ? 'Fake có logic lọc riêng do người viết test viết lại, và viết đúng (còn hạn), nên nó trả 10 trong khi SQL thật trả 30. Fake lệch khỏi bản thật.'
                : 'Double trả số "đẹp" mà người viết test nghĩ DB sẽ trả, chứ không phải số DB thật trả.'}
            </p>
            <p>
              Unit test chứng minh: <i>nếu</i> repo trả 10 thì service tính đúng. Nó không chứng minh repo trả 10. Coverage của gói pricing là
              95% vì <code>PgDiscountRepo</code> thường bị loại khỏi đo đạc.
            </p>
          </>
        ),
        code: `test:@${dbl}`,
        log: log.ok('PASS  pricing  40 tests, 21 ms, coverage 95%'),
      },
      (s) => {
        s.suiteTitle = 'Unit test · pricing';
        s.suite = [
          { name: 'quote: VIP 21h', st: 'pass', info: dbl },
          { name: 'quote: VIP 9h', st: 'pass', info: dbl },
          { name: 'quote: biên 20:00 / 22:00', st: 'pass', info: dbl },
          { name: '… 37 test khác', st: 'pass', info: '21 ms' },
        ];
        s.status = '40/40 unit test xanh: SQL chưa từng được chạy';
        s.statusTone = 'ok';
      },
    );
    r.step(
      {
        title: 'Production: VIP bị tính giá của mã đã hết hạn',
        note: (
          <>
            <p>
              Deploy. Lúc 21:00, user 7 thanh toán: SQL trả dòng hết hạn 30%, giá thành 500.000 × 0,7 × 0,8 = <b>280.000</b> thay vì 360.000.
              User không có mã hết hạn thì ngược lại, mất giảm giá. Lỗi lộ ra qua phàn nàn của khách và báo cáo doanh thu, vài ngày sau.
            </p>
          </>
        ),
        code: 'discount.sql:10-12',
        log: [log.app('order #9912 user=7 total=280.000'), log.warn('finance: lệch doanh thu, mã hết hạn vẫn được áp')],
      },
      (s) => {
        s.repo = 'pg';
        s.repoLine = 'WHERE valid_until < now()';
        s.dbHit = 1;
        s.pkt = { at: 'sr', text: 'percentFor(7) → 30', tone: 'danger' };
        s.calc = [{ text: 'tạm tính: 500.000' }, { text: 'VIP −30% (hết hạn!) → 350.000', tone: 'danger' }, { text: '21:00 giờ vàng → 280.000', tone: 'danger' }];
        s.want = '360.000';
        s.got = '280.000';
        s.verdict = 'fail';
        s.hl = ['repo', 'sut'];
        s.status = 'Production trả 280.000: mock "đẹp", SQL thật sai';
        s.statusTone = 'danger';
      },
    );
    r.step(
      {
        title: 'Integration test với PostgreSQL thật bắt được',
        note: (
          <>
            <p>
              Cách duy nhất kiểm câu SQL là <b>chạy nó trên PostgreSQL thật</b>: bật Postgres trong container, chạy migration, chèn 2 dòng
              (10% còn hạn, 30% hết hạn), gọi <code>PgDiscountRepo.percentFor(7)</code>, mong 10. Test đỏ ngay: <code>got 30, want 10</code>.
            </p>
            <p>
              Đây là việc của <b>integration test</b>, chi tiết ở bài{' '}
              <a href="#/lesson/integration-testing">Integration test với database thật</a>. Unit test và integration test bổ sung cho nhau,
              không thay thế nhau.
            </p>
          </>
        ),
        code: 'discount.sql:10-12',
        log: [log.os('testcontainers: postgres:16 ready (2.8s)'), log.warn('✗ PgDiscountRepoIT.validDiscount: got 30, want 10')],
      },
      (s) => {
        s.pkt = null;
        s.suiteTitle = 'Unit + integration';
        s.suite = [
          { name: '40 unit test (double)', st: 'pass', info: '21 ms' },
          { name: 'IT: mã còn hạn → 10', st: 'fail', info: 'got 30' },
          { name: 'IT: chỉ có mã hết hạn → 0', st: 'fail', info: 'got 30' },
        ];
        s.status = 'Integration test chạy SQL thật: đỏ đúng chỗ';
        s.statusTone = 'danger';
      },
    );
    r.step(
      {
        title: 'Sửa SQL, thêm ORDER BY: xanh',
        note: (
          <p>
            Đổi thành <code>valid_until &gt; now()</code> và thêm <code>ORDER BY pct DESC</code>: không có ORDER BY thì <code>LIMIT 1</code>{' '}
            trả dòng nào là tuỳ kế hoạch thực thi, khi user có nhiều mã còn hạn kết quả có thể đổi giữa các lần chạy. Integration test giờ
            xanh, và giữ lại để không ai gõ ngược dấu lần nữa.
          </p>
        ),
        code: 'discount.sql:14-18',
        log: log.ok('✓ PgDiscountRepoIT 2 passed (3.1s, gồm khởi động container)'),
      },
      (s) => {
        s.sqlFixed = true;
        s.dbHit = 0;
        s.repoLine = 'WHERE valid_until > now()';
        s.calc = [{ text: 'tạm tính: 500.000' }, { text: 'VIP −10% → 450.000' }, { text: '21:00 giờ vàng → 360.000', tone: 'ok' }];
        s.got = '360.000';
        s.verdict = 'pass';
        s.suite[1] = { name: 'IT: mã còn hạn → 10', st: 'pass', info: '1.2 s' };
        s.suite[2] = { name: 'IT: chỉ có mã hết hạn → 0', st: 'pass', info: '0.1 s' };
        s.status = 'Unit test cho logic, integration test cho SQL';
        s.statusTone = 'ok';
      },
    );
  }

  if (scn === 'noassert') {
    r.step(
      {
        title: 'Test khác trong suite: gọi nhưng không kiểm',
        note: (
          <>
            <p>
              Suite còn 30 test khác, nhiều cái được viết vội để "đủ coverage": dựng service, gọi <code>quote</code> (dòng đang tô)… rồi
              hết. Không có dòng assert, hoặc chỉ <code>assertNotNull(result)</code>. Test như vậy chỉ đỏ khi code ném exception.
            </p>
          </>
        ),
        code: 'test:@act',
        log: log.app('quoteRuns(): svc.quote(cart, vip7) // không assert'),
      },
      (s) => {
        restore(s);
        s.suiteTitle = 'Suite pricing · 31 test';
        s.suite = [
          { name: 'quote VIP 21h (có assert)', st: 'pass', info: '' },
          { name: 'quoteRuns (không assert)', st: 'pass', info: '' },
          { name: 'quoteNotNull (assertNotNull)', st: 'pass', info: '' },
          { name: '… 28 test kiểu tương tự', st: 'pass', info: '' },
        ];
        s.panel = 'mutation';
        s.cov = 92;
        s.status = '31/31 xanh, line coverage 92%';
        s.statusTone = 'ok';
      },
    );
    r.step(
      {
        title: 'Coverage 92%: đo dòng đã chạy, không đo dòng đã kiểm',
        note: (
          <p>
            Coverage chỉ trả lời "dòng này có được <i>thực thi</i> trong lúc test không". Test không assert vẫn làm mọi dòng của{' '}
            <code>quote</code> chạy, nên coverage cao. Coverage thấp chắc chắn là dấu hiệu xấu (có code chưa từng chạy); coverage cao thì{' '}
            <b>chưa nói lên gì</b>. Đặt chỉ tiêu cứng "phải 90%" còn khuyến khích đúng kiểu test vô nghĩa này.
          </p>
        ),
        code: 'service:@happy,@total',
        log: log.app('coverage: pricing/price_service.go 92.3% of statements'),
      },
      (s) => {
        s.mutants = MUTANTS.map((t) => ({ text: t, st: 'wait' }));
        s.status = 'Câu hỏi đúng: nếu code sai, test có đỏ không?';
        s.statusTone = 'app';
      },
    );
    r.step(
      {
        title: 'Mutation testing: cài 4 lỗi giả, cả 4 sống sót',
        note: (
          <>
            <p>
              <b>Mutation testing</b> trả lời câu hỏi đó: công cụ sửa code thành các <b>mutant</b> (đổi <code>&gt;=</code> thành{' '}
              <code>&gt;</code>, <code>-</code> thành <code>+</code>, bỏ phép giảm giá…) rồi chạy lại suite. Test đỏ: mutant bị{' '}
              <i>giết</i>. Test vẫn xanh: mutant <i>sống sót</i>, tức là có một bug kiểu đó mà suite không phát hiện.
            </p>
            <p>
              Với các test không assert: <b>4/4 mutant sống sót</b>, mutation score 0%, dù coverage 92%.
            </p>
          </>
        ),
        code: 'service:@happy',
        log: [log.warn('mutants: 4 generated, 0 killed, 4 survived'), log.warn('mutation score: 0%  (line coverage 92%)')],
      },
      (s) => {
        s.mutants.forEach((m) => (m.st = 'survived'));
        s.status = 'Mutation score 0%: suite không bắt được bug nào trong 4 bug giả';
        s.statusTone = 'danger';
      },
    );
    r.step(
      {
        title: 'Thêm assert giá trị và case biên: giết cả 4',
        note: (
          <>
            <p>
              Thay bằng test table-driven có assert con số cụ thể. Case 21h giết mutant bỏ giảm giá và mutant <code>100 + pct</code>; case biên
              20:00 giết <code>h &gt; 20</code>; case biên 22:00 giết <code>h &lt;= 22</code>. Mutation score <b>100%</b>.
            </p>
            <p>
              Công cụ: Stryker (JS/TS, C#), PIT (Java), cargo-mutants (Rust), gremlins/go-mutesting (Go). Mỗi mutant chạy lại suite nên khá
              chậm: chạy cho module quan trọng như tính tiền, hoặc chỉ trên file thay đổi trong PR.
            </p>
          </>
        ),
        code: 'test:@table,@assert',
        log: log.ok('mutants: 4 killed, 0 survived · mutation score 100%'),
      },
      (s) => {
        s.mutants.forEach((m) => (m.st = 'killed'));
        s.suite = [
          { name: 'VIP 21h → 360.000', st: 'pass', info: 'giết M3, M4' },
          { name: 'VIP 9h → 450.000', st: 'pass', info: '' },
          { name: 'biên 20:00 → 360.000', st: 'pass', info: 'giết M1' },
          { name: 'biên 22:00 → 450.000', st: 'pass', info: 'giết M2' },
        ];
        s.suiteTitle = 'Suite mới · 4 test có assert';
        s.status = 'Coverage vẫn 92%, nhưng giờ test thật sự kiểm';
        s.statusTone = 'ok';
      },
    );
  }

  /* ---- Kết ---- */
  r.step(
    {
      title: 'Kim tự tháp kiểm thử',
      note: (
        <>
          <p>
            Một dịch vụ cỡ vừa thường có: <b>khoảng 400 unit test</b> chạy 3 giây (logic, biên, nhánh lỗi), <b>khoảng 60 integration test</b>{' '}
            chạy 40 giây với Postgres thật (SQL, migration, transaction, mapping), và <b>vài e2e test</b> chạy 5 phút qua API/UI thật (luồng
            đặt hàng chính). Đáy rộng vì rẻ và nhanh, đỉnh hẹp vì chậm, giòn, khó tìm nguyên nhân khi đỏ.
          </p>
          <p>
            Phản mẫu là "cây kem ốc quế": rất nhiều e2e, ít unit. Suite chạy 40 phút, đỏ ngẫu nhiên, và không ai muốn chạy nó trước khi push.
          </p>
        </>
      ),
      code: 'test:@table',
      log: log.os('unit 400 (3s) · integration 60 (40s) · e2e 8 (5m)'),
    },
    (s) => {
      s.panel = 'pyramid';
      s.pkt = null;
      s.hl = [];
      s.status = 'Nhiều unit, vừa phải integration, ít e2e';
      s.statusTone = 'app';
    },
  );

  const tips: Record<Scn, string> = {
    normal: 'Thử kịch bản "Phụ thuộc giờ thật" để thấy test flaky, hoặc "Bug trong SQL" để thấy giới hạn của double.',
    realclock: 'Thử kịch bản "Mock quá chi tiết" với loại double mock, rồi đổi sang stub để so.',
    overmock:
      dbl === 'mock'
        ? 'Đổi loại double sang stub hoặc fake: cùng refactor đó, suite xanh.'
        : 'Đổi loại double sang mock: cùng refactor đó, 12 test vỡ.',
    sqlbug: 'Thử đổi loại double sang fake: fake cũng không cứu được, vì nó không chạy SQL.',
    noassert: 'Thử kịch bản "Bình thường" để xem bộ test table-driven hoàn chỉnh.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <ul>
            <li>
              Tách phụ thuộc bằng interface + tiêm qua constructor, để test thay được DB và đồng hồ. Mỗi test theo{' '}
              <b>Arrange – Act – Assert</b>, kỳ vọng là con số tính tay.
            </li>
            <li>
              <b>Stub</b> trả giá trị cố định, <b>fake</b> là bản cài đặt gọn chạy được, <b>mock</b> ghi lại và kiểm lời gọi. Stub/fake cho
              câu hỏi, mock cho mệnh lệnh có tác dụng phụ.
            </li>
            <li>
              Thứ không tất định (giờ, ngẫu nhiên) phải tiêm vào; test bám hành vi, không bám thứ tự gọi nội bộ; SQL chỉ kiểm được bằng DB
              thật; coverage không thay được assert.
            </li>
          </ul>
          <p>{tips[scn]}</p>
        </>
      ),
      code: 'test:@arrange,@act,@assert',
      log: log.ok('done'),
    },
    (s) => {
      s.status = 'Test nhanh, tất định, bám hành vi';
      s.statusTone = 'ok';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PKT_POS: Record<Spot, [number, number]> = { ts: [285, 152], sr: [625, 98], sc: [625, 214] };

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (k: string) => s.hl.includes(k);
  const phases: { k: S['phase']; t: string }[] = [
    { k: 'arrange', t: 'Arrange · chuẩn bị' },
    { k: 'act', t: 'Act · gọi quote()' },
    { k: 'assert', t: 'Assert · so kết quả' },
  ];
  const order = ['none', 'arrange', 'act', 'assert'];
  const repoTone: Tone = s.repo === 'pg' ? (s.dbHit === 1 && !s.sqlFixed ? 'danger' : 'net') : 'app';
  return (
    <Stage label="Unit test, test double và kim tự tháp kiểm thử">
      {/* Test */}
      <Box x={20} y={20} w={220} h={220} title="Test" sub={s.testName} tone="app" active={on('test')}>
        {phases.map((p, i) => {
          const cur = s.phase === p.k;
          const done = order.indexOf(s.phase) > order.indexOf(p.k);
          return (
            <g key={p.k} className={`tone-${done ? 'ok' : cur ? 'app' : 'muted'}`}>
              <rect
                x={12}
                y={52 + i * 30}
                width={196}
                height={24}
                rx={6}
                style={{ fill: cur ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: cur ? 2 : 1 }}
              />
              <text x={22} y={69 + i * 30} fontSize={14}>
                {done ? '✓ ' : ''}
                {p.t}
              </text>
            </g>
          );
        })}
        <text x={12} y={164} fontSize={14}>
          want: <tspan className="mono">{s.want ?? '…'}</tspan>
        </text>
        <text x={12} y={186} fontSize={14} style={{ fill: s.verdict === 'fail' ? 'var(--c-danger)' : undefined }}>
          got: <tspan className="mono">{s.got ?? '…'}</tspan>
        </text>
      </Box>
      {s.verdict !== 'none' && (
        <Pill x={130} y={208} anchor="middle" text={s.verdict === 'pass' ? 'XANH ✓' : 'ĐỎ ✗'} tone={s.verdict === 'pass' ? 'ok' : 'danger'} solid />
      )}

      {/* SUT */}
      <Box x={330} y={20} w={240} h={220} title="PriceService" sub="code thật, không giả" tone="dns" active={on('sut')}>
        {s.calc.length === 0 && (
          <text x={12} y={80} fontSize={14} style={{ fill: 'var(--muted)' }}>
            (chưa chạy)
          </text>
        )}
        {s.calc.map((c, i) => (
          <text key={i} x={12} y={70 + i * 26} fontSize={14} style={{ fill: c.tone ? `var(--c-${c.tone})` : undefined }}>
            {c.text}
          </text>
        ))}
        {s.sutNote && (
          <text x={12} y={204} fontSize={13} style={{ fill: 'var(--c-kernel)' }}>
            {s.sutNote}
          </text>
        )}
      </Box>

      {/* Repo */}
      <Box x={680} y={20} w={260} h={100} title="DiscountRepo" sub={DBL_SUB[s.repo]} tone={repoTone} active={on('repo')}>
        <text x={12} y={78} fontSize={13} className="mono">
          {s.repoLine}
        </text>
      </Box>
      <Pill x={928 - (DBL_NAME[s.repo].length * 6.7 + 14)} y={28} text={DBL_NAME[s.repo]} tone={repoTone} solid />

      {/* Clock */}
      <Box
        x={680}
        y={140}
        w={260}
        h={100}
        title="Clock"
        sub={s.clockReal ? 'giờ thật của máy chạy test' : 'FixedClock: giờ cố định'}
        tone={s.clockReal ? 'kernel' : 'app'}
        active={on('clock')}
      >
        <text x={12} y={84} fontSize={24} fontWeight={700} className="mono">
          {s.clockText}
        </text>
      </Box>
      <Pill x={928 - ((s.clockReal ? 4 : 5) * 6.7 + 14)} y={148} text={s.clockReal ? 'thật' : 'fixed'} tone={s.clockReal ? 'kernel' : 'app'} solid />

      <Wire from={[240, 130]} to={[330, 130]} tone="app" arrow="end" active={s.pkt?.at === 'ts'} />
      <Wire from={[570, 70]} to={[680, 70]} tone={repoTone} arrow="end" active={s.pkt?.at === 'sr'} />
      <Wire from={[570, 190]} to={[680, 190]} tone={s.clockReal ? 'kernel' : 'app'} arrow="end" active={s.pkt?.at === 'sc'} />
      {(['ts', 'sr', 'sc'] as Spot[]).map((k) => {
        const p = s.pkt?.at === k ? s.pkt : null;
        const [x, y] = PKT_POS[k];
        return <Packet key={`p-${k}`} x={x} y={y} layers={[{ text: p?.text ?? '·', tone: p?.tone ?? 'app' }]} visible={!!p} />;
      })}

      {/* Suite */}
      <Html x={20} y={262} w={440} h={200}>
        <MiniTable
          title={s.suiteTitle}
          head={['', 'test', 'ghi chú']}
          tone={s.suite.some((x) => x.st === 'fail' || x.st === 'flaky') ? 'danger' : s.suite.length ? 'ok' : 'muted'}
          rows={s.suite.slice(0, 5).map((x) => [
            <b key="i" style={{ color: ST_COLOR[x.st] }}>
              {ST_ICON[x.st]}
            </b>,
            x.name,
            x.info,
          ])}
          empty="(chưa chạy test nào)"
        />
      </Html>

      {/* Panel phải */}
      <RightPanel s={s} />

      <Box x={20} y={476} w={920} h={50} title={s.status} tone={s.statusTone} />
    </Stage>
  );
}

const ST_ICON: Record<TestSt, string> = { wait: '…', pass: '✓', fail: '✗', flaky: '~' };
const ST_COLOR: Record<TestSt, string> = {
  wait: 'var(--muted)',
  pass: 'var(--c-ok)',
  fail: 'var(--c-danger)',
  flaky: 'var(--c-kernel)',
};

function mark(ok: boolean | null) {
  return ok === null ? '' : ok ? '✓' : '✗';
}

function RightPanel({ s }: { s: S }) {
  const X = 480;
  const Y = 262;
  const W = 460;
  const H = 200;
  if (s.panel === 'rules')
    return (
      <Html x={X} y={Y} w={W} h={H}>
        <MiniTable
          title="Luật tính giá (đặc tả)"
          tone="dns"
          head={['bước', 'quy tắc', 'lấy từ']}
          rows={[
            ['tạm tính', 'Σ giá × số lượng = 500.000', 'giỏ hàng'],
            ['VIP', 'giảm % theo user (7 → 10%)', 'DiscountRepo'],
            ['giờ vàng', '20:00–21:59 giảm thêm 20%', 'Clock'],
          ]}
        />
      </Html>
    );
  if (s.panel === 'double') {
    if (s.repo === 'fake')
      return (
        <Html x={X} y={Y} w={W} h={H}>
          <MiniTable
            title="Fake: List<Discount> trong RAM · now = 30/11"
            tone="app"
            head={['user_id', 'pct', 'valid_until', 'còn hạn?']}
            rows={[
              ['7', '10', '31/12/2026', '✓'],
              ['7', '30', '01/10/2026', '✗'],
              ['8', '5', '31/12/2026', '✓'],
            ]}
            highlight={s.fakeHit ? [0] : []}
          />
        </Html>
      );
    if (s.repo === 'mock') return <MockPanel s={s} />;
    return (
      <Html x={X} y={Y} w={W} h={H}>
        <MiniTable
          title="Stub: câu trả lời cố định"
          tone="app"
          head={['lời gọi', 'trả về', '']}
          rows={[
            ['percentFor(7)', '10', s.stubHit ? '← service gọi' : ''],
            ['percentFor(8)', '10', 'vẫn 10'],
            ['percentFor(999)', '10', 'vẫn 10'],
          ]}
          highlight={s.stubHit ? [0] : []}
        />
      </Html>
    );
  }
  if (s.panel === 'clock') return <ClockPanel s={s} />;
  if (s.panel === 'db')
    return (
      <Html x={X} y={Y} w={W} h={H}>
        <MiniTable
          title="discounts (PostgreSQL) · now() = 30/11/2026"
          tone={s.sqlFixed ? 'ok' : 'net'}
          head={['user_id', 'pct', 'valid_until', 'SQL trả?']}
          rows={[
            ['7', '10', '2026-12-31', s.sqlFixed ? '✓ trả' : '✗ bỏ qua'],
            ['7', '30', '2026-10-01 (hết hạn)', s.sqlFixed ? 'bỏ qua' : '⚠ trả'],
            ['8', '5', '2026-12-31', '-'],
          ]}
          highlight={s.dbHit >= 0 ? [s.dbHit] : []}
        />
        <div className="mono" style={{ fontSize: 12, marginTop: 8, color: s.sqlFixed ? 'var(--c-ok)' : 'var(--c-danger)' }}>
          WHERE user_id = $1 AND valid_until {s.sqlFixed ? '>' : '<'} now()
          {s.sqlFixed ? ' ORDER BY pct DESC' : ''}
        </div>
      </Html>
    );
  if (s.panel === 'mutation') return <MutationPanel s={s} />;
  return <Pyramid />;
}

function MockPanel({ s }: { s: S }) {
  return (
    <Html x={480} y={262} w={460} h={200}>
      <div style={{ display: 'flex', gap: 10 }}>
        <div style={{ flex: 1 }}>
          <MiniTable
            title="Kỳ vọng (expect)"
            tone="app"
            head={['', '']}
            rows={s.expects.map((e) => [e.text, <b key="m" style={{ color: e.ok === false ? 'var(--c-danger)' : 'var(--c-ok)' }}>{mark(e.ok)}</b>])}
            empty="(chưa đặt)"
          />
        </div>
        <div style={{ flex: 1 }}>
          <MiniTable
            title="Mock đã ghi lại"
            tone="dns"
            head={['', '']}
            rows={s.calls.map((e) => [e.text, <b key="m" style={{ color: e.ok === false ? 'var(--c-danger)' : 'var(--c-ok)' }}>{mark(e.ok)}</b>])}
            empty="(chưa có lời gọi)"
          />
        </div>
      </div>
    </Html>
  );
}

function ClockPanel({ s }: { s: S }) {
  const x0 = 500;
  const x1 = 920;
  const ay = 400;
  const hx = (h: number) => x0 + ((x1 - x0) * h) / 24;
  return (
    <g>
      <Label x={480} y={282} size={15} weight={600}>
        Test chạy lúc mấy giờ?
      </Label>
      <rect x={480} y={262} width={460} height={200} rx={10} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
      <g className="tone-ok">
        <rect x={hx(20)} y={ay - 70} width={hx(22) - hx(20)} height={86} rx={3} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
      </g>
      <Label x={hx(21)} y={ay + 34} size={12} anchor="middle" tone="ok">
        giờ vàng
      </Label>
      <line x1={x0} x2={x1} y1={ay} y2={ay} style={{ stroke: 'var(--muted)', strokeWidth: 1.5 }} />
      {[0, 6, 12, 18, 24].map((h) => (
        <text key={h} x={hx(h)} y={ay + 18} fontSize={11} textAnchor="middle" className="mono" style={{ fill: 'var(--muted)' }}>
          {h}h
        </text>
      ))}
      {s.runs.map((r, i) => {
        const ly = ay - 16 - (i % 3) * 16;
        const c = r.ok ? 'var(--c-ok)' : 'var(--c-danger)';
        return (
          <g key={i}>
            <line x1={hx(r.h)} x2={hx(r.h)} y1={ly + 3} y2={ay} style={{ stroke: c, strokeWidth: 1, strokeDasharray: '2 2' }} />
            <circle cx={hx(r.h)} cy={ay} r={5} style={{ fill: c }} />
            <text x={hx(r.h)} y={ly} fontSize={11} textAnchor="middle" className="mono" style={{ fill: c }}>
              {r.label}
            </text>
          </g>
        );
      })}
      <Label x={490} y={310} size={12} tone="muted">
        chấm xanh/đỏ: kết quả test theo giờ mà service nhìn thấy
      </Label>
    </g>
  );
}

function MutationPanel({ s }: { s: S }) {
  const killed = s.mutants.filter((m) => m.st === 'killed').length;
  const done = s.mutants.some((m) => m.st !== 'wait');
  return (
    <g>
      <Label x={480} y={278} size={14}>
        line coverage
      </Label>
      <rect x={580} y={266} width={250} height={16} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
      <rect x={580} y={266} width={2.5 * s.cov} height={16} rx={4} style={{ fill: 'var(--c-ok)', opacity: 0.7 }} />
      <Label x={840} y={279} size={14} mono>
        {s.cov}%
      </Label>
      <Label x={480} y={304} size={14}>
        mutation score
      </Label>
      <rect x={580} y={292} width={250} height={16} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
      {done && (
        <rect
          x={580}
          y={292}
          width={Math.max(2, (250 * killed) / Math.max(1, s.mutants.length))}
          height={16}
          rx={4}
          style={{ fill: killed ? 'var(--c-ok)' : 'var(--c-danger)', opacity: 0.7 }}
        />
      )}
      <Label x={840} y={305} size={14} mono>
        {done ? `${Math.round((100 * killed) / Math.max(1, s.mutants.length))}%` : '?'}
      </Label>
      <Html x={480} y={318} w={460} h={144}>
        <MiniTable
          tone={!done ? 'muted' : killed === s.mutants.length ? 'ok' : 'danger'}
          head={['mutant', 'thay đổi trong quote()', 'kết quả']}
          rows={s.mutants.map((m, i) => [
            `M${i + 1}`,
            m.text,
            <b key="r" style={{ color: m.st === 'killed' ? 'var(--c-ok)' : m.st === 'survived' ? 'var(--c-danger)' : 'var(--muted)' }}>
              {m.st === 'killed' ? 'bị giết' : m.st === 'survived' ? 'sống sót' : '…'}
            </b>,
          ])}
          empty="(chưa sinh mutant)"
        />
      </Html>
    </g>
  );
}

function Pyramid() {
  const ax = 610;
  const top = 270;
  const base = 456;
  const half = 125;
  const wAt = (y: number) => (half * (y - top)) / (base - top);
  const layer = (y1: number, y2: number, tone: Tone, name: string, info: string, sub: string) => (
    <g className={`tone-${tone}`}>
      <polygon
        points={`${ax - wAt(y1)},${y1} ${ax + wAt(y1)},${y1} ${ax + wAt(y2)},${y2} ${ax - wAt(y2)},${y2}`}
        style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }}
      />
      <text x={ax} y={y2 - 14} fontSize={14} fontWeight={700} textAnchor="middle">
        {name}
      </text>
      <text x={760} y={(y1 + y2) / 2 - 2} fontSize={14} className="tone-text">
        {info}
      </text>
      <text x={760} y={(y1 + y2) / 2 + 15} fontSize={12} style={{ fill: 'var(--muted)' }}>
        {sub}
      </text>
    </g>
  );
  return (
    <g>
      {layer(top, 332, 'danger', 'E2E', '8 luồng · 5 phút', 'API/UI thật, giòn')}
      {layer(332, 394, 'net', 'Integration', '60 test · 40 giây', 'Postgres thật: SQL, migration')}
      {layer(394, base, 'ok', 'Unit', '400 test · 3 giây', 'logic, biên, nhánh lỗi')}
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần unit test</h2>
      <p>
        Mỗi lần sửa code, bạn cần biết mình có làm hỏng chỗ khác không. Kiểm tay bằng Postman sau mỗi thay đổi thì chậm và hay quên.{' '}
        <b>Unit test</b> là đoạn code gọi một đơn vị logic (hàm, class) với đầu vào biết trước và kiểm đầu ra. Chạy trong mili giây, nên
        chạy được sau mỗi lần lưu file và trên CI cho mọi commit.
      </p>
      <ul>
        <li>Bắt lỗi logic sớm, ở chỗ rẻ nhất để sửa.</li>
        <li>Hỗ trợ refactor: test xanh xác nhận các hành vi đã được kiểm; vẫn cần xem độ bao phủ tình huống và chất lượng assertion.</li>
        <li>Là tài liệu sống: đọc tên test biết hàm phải làm gì ở các trường hợp biên.</li>
      </ul>

      <h2>Cách hoạt động</h2>
      <p>
        <b>Arrange – Act – Assert</b>: chuẩn bị (double, dữ liệu, kỳ vọng), gọi đúng một hành vi, so kết quả. Để test được logic mà không
        dựng DB, code phải nhận phụ thuộc qua <b>interface</b> và <b>constructor injection</b> (xem{' '}
        <a href="#/lesson/layered-architecture">Controller, service, repository & DI</a>). Khi test, truyền <b>test double</b> thay cho bản
        thật.
      </p>
      <table>
        <thead>
          <tr>
            <th>Double</th>
            <th>Là gì</th>
            <th>Dùng khi</th>
            <th>Rủi ro</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Stub</td>
            <td>Trả giá trị cố định, không logic</td>
            <td>SUT cần một giá trị đầu vào (giá, giờ, cấu hình)</td>
            <td>Không phát hiện gọi sai tham số</td>
          </tr>
          <tr>
            <td>Fake</td>
            <td>Bản cài đặt gọn chạy được (repo trong RAM, SMTP giả)</td>
            <td>Nhiều test dùng chung, cần hành vi gần thật</td>
            <td>Lệch khỏi bản thật (SQL, ràng buộc, múi giờ)</td>
          </tr>
          <tr>
            <td>Mock</td>
            <td>Ghi lại lời gọi, cuối test kiểm kỳ vọng</td>
            <td>Phụ thuộc là lệnh có tác dụng phụ: trừ tiền, gửi email, publish event</td>
            <td>Khoá chặt cách cài đặt, vỡ khi refactor</td>
          </tr>
          <tr>
            <td>Spy</td>
            <td>Bọc bản thật hoặc stub, ghi lại lời gọi để kiểm sau</td>
            <td>Muốn hành vi thật nhưng vẫn đếm lời gọi</td>
            <td>Giống mock</td>
          </tr>
        </tbody>
      </table>
      <p>
        Nhiều thư viện gọi mọi thứ là "mock" (<code>vi.fn()</code>, <code>Mockito.mock</code>). Điều quan trọng không phải cái tên mà là bạn
        đang <i>assert kết quả</i> hay <i>verify lời gọi</i>.
      </p>

      <h2>Bốn kịch bản trong mô phỏng</h2>
      <table>
        <thead>
          <tr>
            <th>Kịch bản</th>
            <th>Triệu chứng</th>
            <th>Cách sửa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Phụ thuộc giờ thật</td>
            <td>Xanh 21h trên laptop, đỏ 9h sáng hoặc trên runner UTC</td>
            <td>Tiêm Clock; test dùng giờ cố định, thêm case biên 20:00 và 22:00</td>
          </tr>
          <tr>
            <td>Mock quá chi tiết</td>
            <td>Refactor không đổi hành vi mà 12 test đỏ</td>
            <td>Assert kết quả; chỉ verify tác dụng phụ quan trọng, không verify thứ tự</td>
          </tr>
          <tr>
            <td>Bug trong SQL</td>
            <td>Unit test xanh, production tính sai</td>
            <td>Integration test với PostgreSQL thật cho tầng repository</td>
          </tr>
          <tr>
            <td>Coverage cao, thiếu assert</td>
            <td>92% coverage, mutation score 0%</td>
            <td>Assert con số cụ thể, case biên; đo bằng mutation testing</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Unit" là một class.</b> Unit là một hành vi. Test qua public API của service, kể cả khi nó dùng vài class nội bộ; chỉ thay
          những phụ thuộc chậm hoặc không tất định (DB, mạng, giờ, ngẫu nhiên).
        </li>
        <li>
          <b>Mock mọi thứ.</b> Mock cả class nội bộ, cả value object: test thành bản sao của code, không bắt được lỗi, vỡ khi refactor.
        </li>
        <li>
          <b>Tính kỳ vọng bằng chính công thức trong code.</b> Code sai thì test sai theo. Viết con số cụ thể.
        </li>
        <li>
          <b>Test phụ thuộc nhau</b> (biến toàn cục, dữ liệu dùng chung): chạy riêng thì xanh, chạy cả suite thì đỏ, hoặc ngược lại. Mỗi test
          tự dựng mọi thứ nó cần.
        </li>
        <li>
          <b>Chạy lại cho xanh.</b> Test flaky phải được sửa hoặc cách ly ngay, nếu không đội sẽ học cách lờ màu đỏ.
        </li>
        <li>
          <b>Coverage là mục tiêu.</b> Coverage là đèn báo vùng chưa test, không phải điểm chất lượng.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`go test ./... -run TestQuote -v -count=1      # -count=1: bỏ cache kết quả
go test ./... -shuffle=on -race -cover        # xáo thứ tự, bắt data race, đo coverage
npx vitest run --coverage                     # Node: Vitest/Jest
./mvnw test -Dtest=PriceServiceTest           # Java: JUnit 5 + Mockito
dotnet test --collect:"XPlat Code Coverage"   # .NET: xUnit + NSubstitute/Moq
cargo test quote_theo_gio -- --nocapture      # Rust
npx stryker run | mvn pitest:mutationCoverage | cargo mutants   # mutation testing`}</code>
      </pre>
      <p>
        Unit test chạy trước tiên trong pipeline vì rẻ nhất (bài <a href="#/lesson/cicd-deploy">CI/CD</a>). Phần SQL, migration, ràng
        buộc của DB thì để <a href="#/lesson/integration-testing">integration test với database thật</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'unit-testing',
  section: 'eng',
  order: 852,
  level: 'Junior',
  title: 'Unit test, mock & kim tự tháp kiểm thử',
  short: 'Unit test',
  summary:
    'Viết test cho một service tính giá: arrange–act–assert, tách phụ thuộc bằng interface, dùng stub/mock/fake đúng chỗ, và vì sao test mock quá nhiều vẫn để lọt bug.',
  code: [
    { name: 'test', lang: 'go', source: '', variants: TEST, caption: 'File test: stub, fake, FixedClock, test table-driven và một test mock' },
    { name: 'service', lang: 'go', source: '', variants: SERVICE, caption: 'Code cần test: PriceService nhận DiscountRepo và Clock qua constructor' },
    { name: 'discount.sql', lang: 'sql', source: SQL, caption: 'Bảng discounts và câu SQL của repo thật' },
  ],
  inputs: [
    {
      key: 'double',
      label: 'Loại test double cho DiscountRepo',
      type: 'select',
      options: [
        { value: 'stub', label: 'Stub: trả giá trị cố định' },
        { value: 'fake', label: 'Fake: repo trong RAM chạy thật' },
        { value: 'mock', label: 'Mock: kiểm lời gọi' },
      ],
    },
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'normal', label: 'Bình thường: table-driven + case biên' },
        { value: 'realclock', label: 'Phụ thuộc giờ thật (flaky)' },
        { value: 'overmock', label: 'Mock quá chi tiết + refactor' },
        { value: 'sqlbug', label: 'Bug trong SQL của repo thật' },
        { value: 'noassert', label: 'Coverage 92% nhưng thiếu assert' },
      ],
    },
  ],
  defaults: { double: 'stub', scenario: 'normal' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Test và test double' },
    { tone: 'dns', label: 'Code thật đang được test' },
    { tone: 'net', label: 'PostgreSQL thật' },
    { tone: 'kernel', label: 'Đầu vào không tất định (giờ thật)' },
    { tone: 'ok', label: 'Xanh / đúng' },
    { tone: 'danger', label: 'Đỏ / sai' },
  ],
};

export default lesson;
