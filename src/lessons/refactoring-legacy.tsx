import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type SK = 'db' | 'http' | 'clock' | 'lines' | 'disc' | 'tax' | 'round' | 'side';
type StripSt = 'raw' | 'seam' | 'moved' | 'bad';

interface JLine {
  t: string;
  k?: 'add' | 'del' | 'hl';
}

interface Panel {
  title: string;
  tone: Tone;
  lines: JLine[];
}

interface Tbl {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
  tone: Tone;
}

interface Item {
  name: string;
  sub: string;
  tone: Tone;
}

interface KV {
  k: string;
  v: string;
  tone?: Tone;
}

interface S {
  fnSub: string;
  strips: Record<SK, StripSt>;
  hl: SK[];
  midTitle: string;
  midSub: string;
  items: Item[];
  itemsHl: number[];
  safety: KV[];
  left: Panel;
  tbl: Tbl;
  status: string;
  tone: Tone;
  clock: string;
}

const STRIPS: { k: SK; raw: string; n: string; tone: Tone; seam?: string; moved?: string }[] = [
  { k: 'db', raw: 'db.Query khách hàng', n: '40 dòng', tone: 'hw', seam: 'd.Customers.Get()' },
  { k: 'http', raw: 'http.Get tỷ giá', n: '35 dòng', tone: 'net', seam: 'd.Rates.Get()' },
  { k: 'clock', raw: 'time.Now() rải rác', n: '9 chỗ', tone: 'kernel', seam: 'd.Clock.Now()' },
  { k: 'lines', raw: 'dòng hàng + quy đổi', n: '120 dòng', tone: 'app', moved: 'computeLines()' },
  { k: 'disc', raw: '14 nhánh giảm giá lồng nhau', n: '310 dòng', tone: 'danger', moved: 'applyDiscounts(rules)' },
  { k: 'tax', raw: 'thuế VAT 8% / 10%', n: '90 dòng', tone: 'app', moved: 'computeTax()' },
  { k: 'round', raw: 'làm tròn', n: '45 dòng', tone: 'app', moved: 'roundVND()' },
  { k: 'side', raw: 'UPDATE invoices + gửi email', n: '60 dòng', tone: 'hw', moved: 'caller: lưu + email' },
];

const LEGACY: JLine[] = [
  { t: 'func calculateInvoice(orderID int64) (*Invoice, error) {' },
  { t: '  row := db.QueryRow("SELECT … FROM customers …")  // l.14' },
  { t: '  fx, _ := http.Get("https://fx.internal/usd")     // l.88' },
  { t: '  if c.Type == "VIP" { if o.Coupon != nil {         // l.301' },
  { t: '    if time.Now().Year() >= 2020 { d += o.Coupon.Pct' },
  { t: '  db.Exec("UPDATE invoices …"); mail.Send(…)      // l.780' },
];

/* ---------------- Code ---------------- */

const GOLDEN: CodeFile['variants'] = {
  go: {
    file: 'invoice_golden_test.go',
    source: `// Characterization test: chụp hành vi HIỆN TẠI, không phán xét đúng sai
var update = flag.Bool("update", false, "ghi lại golden file") «update»

func TestCalculateInvoice_Golden(t *testing.T) {
	cases := loadCases(t, "testdata/invoices_anon.jsonl") // 5.000 đơn thật đã ẩn danh «load»
	deps := Deps{ «seam»
		Clock:     FixedClock("2026-11-01T00:00:00+07:00"), «seam»
		Rates:     FakeRates{"USD": 25_400, "JPY": 168}, «seam»
		Customers: NewCustomerFixture(cases), «seam»
	}
	var got bytes.Buffer
	for _, c := range cases {
		inv, err := CalculateInvoice(context.Background(), deps, c.Order) «run»
		fmt.Fprintf(&got, "%s\\t%s\\t%v\\n", c.ID, inv.Canonical(), err) // cả lỗi cũng chụp «snapshot»
	}
	path := "testdata/invoices.golden"
	if *update { // go test -run Golden -update «update»
		os.WriteFile(path, got.Bytes(), 0o644) «update»
		return
	}
	want, _ := os.ReadFile(path)
	if diff := cmp.Diff(string(want), got.String()); diff != "" { «compare»
		t.Fatalf("hành vi đã đổi (-cũ +mới):\\n%s", diff) «compare»
	}
}`,
  },
  node: {
    file: 'invoice.golden.test.ts',
    source: `// Characterization test: chụp hành vi HIỆN TẠI, không phán xét đúng sai
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const cases = readFileSync('testdata/invoices_anon.jsonl', 'utf8') // 5.000 đơn thật đã ẩn danh «load»
  .trim().split('\\n').map((l) => JSON.parse(l)); «load»

const deps: Deps = { «seam»
  clock: fixedClock('2026-11-01T00:00:00+07:00'), «seam»
  rates: fakeRates({ USD: 25_400, JPY: 168 }), «seam»
  customers: customerFixture(cases), «seam»
};

test('calculateInvoice giữ nguyên hành vi', async () => {
  const out: string[] = [];
  for (const c of cases) {
    const r = await calculateInvoice(deps, c.order).then(canonical, (e) => \`ERR \${e.message}\`); «run»
    out.push(\`\${c.id}\\t\${r}\`); // cả lỗi cũng chụp «snapshot»
  }
  // lần đầu: ghi file; cập nhật có chủ đích: vitest -u «update»
  await expect(out.join('\\n')).toMatchFileSnapshot('testdata/invoices.golden'); «compare»
});`,
  },
  java: {
    file: 'InvoiceGoldenTest.java',
    source: `// Characterization test: chụp hành vi HIỆN TẠI, không phán xét đúng sai
class InvoiceGoldenTest {
  @Test
  void calculateInvoiceKeepsBehavior() throws Exception {
    List<Case> cases = Cases.load("testdata/invoices_anon.jsonl"); // 5.000 đơn thật đã ẩn danh «load»
    Deps deps = new Deps( «seam»
        Clock.fixed(Instant.parse("2026-10-31T17:00:00Z"), ZoneId.of("Asia/Ho_Chi_Minh")), «seam»
        new FakeRates(Map.of("USD", 25_400L, "JPY", 168L)), «seam»
        CustomerFixture.from(cases)); «seam»
    StringBuilder out = new StringBuilder();
    for (Case c : cases) {
      String r;
      try { r = new InvoiceCalculator(deps).calculate(c.order()).canonical(); } «run»
      catch (Exception e) { r = "ERR " + e.getMessage(); } // cả lỗi cũng chụp «snapshot»
      out.append(c.id()).append('\\t').append(r).append('\\n'); «snapshot»
    }
    // lần đầu: duyệt *.received.txt thành *.approved.txt «update»
    Approvals.verify(out.toString()); // khác approved → fail kèm diff «compare»
  }
}`,
  },
  csharp: {
    file: 'InvoiceGoldenTests.cs',
    source: `// Characterization test: chụp hành vi HIỆN TẠI, không phán xét đúng sai
public class InvoiceGoldenTests
{
    [Fact]
    public Task CalculateInvoice_KeepsBehavior()
    {
        var cases = Cases.Load("testdata/invoices_anon.jsonl"); // 5.000 đơn thật đã ẩn danh «load»
        var deps = new Deps( «seam»
            Clock: new FakeTimeProvider(DateTimeOffset.Parse("2026-11-01T00:00:00+07:00")), «seam»
            Rates: new FakeRates(new() { ["USD"] = 25_400, ["JPY"] = 168 }), «seam»
            Customers: CustomerFixture.From(cases)); «seam»
        var sb = new StringBuilder();
        foreach (var c in cases)
        {
            string r;
            try { r = new InvoiceCalculator(deps).Calculate(c.Order).Canonical(); } «run»
            catch (Exception e) { r = "ERR " + e.Message; } // cả lỗi cũng chụp «snapshot»
            sb.Append(c.Id).Append('\\t').Append(r).Append('\\n'); «snapshot»
        }
        // lần đầu: chấp nhận *.received.txt thành *.verified.txt «update»
        return Verify(sb.ToString()); // khác verified → fail kèm diff «compare»
    }
}`,
  },
  rust: {
    file: 'invoice_golden.rs',
    source: `// Characterization test: chụp hành vi HIỆN TẠI, không phán xét đúng sai
#[tokio::test]
async fn calculate_invoice_keeps_behavior() {
    let cases = load_cases("testdata/invoices_anon.jsonl"); // 5.000 đơn thật đã ẩn danh «load»
    let deps = Deps { «seam»
        clock: Arc::new(FixedClock::parse("2026-11-01T00:00:00+07:00")), «seam»
        rates: Arc::new(FakeRates::from([("USD", 25_400), ("JPY", 168)])), «seam»
        customers: Arc::new(CustomerFixture::from(&cases)), «seam»
    };
    let mut out = String::new();
    for c in &cases {
        let r = match calculate_invoice(&deps, &c.order).await { «run»
            Ok(inv) => inv.canonical(),
            Err(e) => format!("ERR {e}"), // cả lỗi cũng chụp «snapshot»
        };
        out.push_str(&format!("{}\\t{}\\n", c.id, r)); «snapshot»
    }
    // lần đầu / cập nhật có chủ đích: cargo insta review «update»
    insta::assert_snapshot!("invoices", out); // khác snapshot → fail kèm diff «compare»
}`,
  },
};

const INVOICE: CodeFile['variants'] = {
  go: {
    file: 'invoice.go',
    source: `// invoice.go sau refactor: phụ thuộc đi qua seam, giảm giá là bảng luật
type Deps struct { «deps»
	Clock     Clock        // trước: time.Now() rải rác 9 chỗ «deps»
	Rates     RateClient   // trước: http.Get("https://fx…") giữa hàm «deps»
	Customers CustomerRepo // trước: db.QueryRow(...) giữa hàm «deps»
}

func CalculateInvoice(ctx context.Context, d Deps, o Order) (Invoice, error) { «calc»
	cust, err := d.Customers.Get(ctx, o.CustomerID)
	if err != nil {
		return Invoice{}, err
	}
	lines := computeLines(o, d.Rates)                      // làm tròn TỪNG dòng như bản cũ «lines»
	disc := applyDiscounts(discountRules, cust, o, lines, d.Clock.Now()) «rules»
	tax := computeTax(lines, disc) «tax»
	return roundVND(lines, disc, tax), nil // không ghi DB, không gửi email «round»
}

// Thứ tự giữ nguyên như 14 nhánh if cũ, kể cả VIP + coupon cộng dồn (ticket BILL-311)
var discountRules = []DiscountRule{ «rules»
	VIPRule{}, CouponRule{Stack: true}, LegacyFreeShip{Before: 2019}, SeasonalRule{}, «rules»
	TieredB2B{Tiers: []Tier{{Min: 100, Pct: 5}, {Min: 500, Pct: 8}}}, // tính năng mới: 1 dòng «tiered»
}

func ShadowCalculate(ctx context.Context, d Deps, o Order) (Invoice, error) { «shadow»
	oldInv, err := legacyCalculateInvoice(ctx, d, o) // kết quả vẫn trả cho khách «shadow»
	if newInv, nerr := CalculateInvoice(ctx, d, o); nerr != nil || newInv.Total != oldInv.Total { «shadow»
		slog.Warn("invoice_shadow_diff", "order", o.ID, "old", oldInv.Total, "new", newInv.Total) «shadow»
	}
	return oldInv, err
}`,
  },
  node: {
    file: 'invoice.ts',
    source: `// invoice.ts sau refactor: phụ thuộc đi qua seam, giảm giá là bảng luật
export interface Deps { «deps»
  clock: { now(): Date };   // trước: new Date() rải rác 9 chỗ «deps»
  rates: RateClient;        // trước: fetch('https://fx…') giữa hàm «deps»
  customers: CustomerRepo;  // trước: pool.query(...) giữa hàm «deps»
}

export async function calculateInvoice(d: Deps, o: Order): Promise<Invoice> { «calc»
  const cust = await d.customers.get(o.customerId);
  const lines = await computeLines(o, d.rates);   // làm tròn TỪNG dòng như bản cũ «lines»
  const disc = applyDiscounts(discountRules, cust, o, lines, d.clock.now()); «rules»
  const tax = computeTax(lines, disc); «tax»
  return roundVnd(lines, disc, tax); // không ghi DB, không gửi email «round»
}

// Thứ tự giữ nguyên như 14 nhánh if cũ, kể cả VIP + coupon cộng dồn (ticket BILL-311)
const discountRules: DiscountRule[] = [ «rules»
  vipRule, couponRule({ stack: true }), legacyFreeShip({ before: 2019 }), seasonalRule, «rules»
  tieredB2B([{ min: 100, pct: 5 }, { min: 500, pct: 8 }]), // tính năng mới: 1 dòng «tiered»
];

export async function shadowCalculate(d: Deps, o: Order): Promise<Invoice> { «shadow»
  const oldInv = await legacyCalculateInvoice(d, o); // kết quả vẫn trả cho khách «shadow»
  const newInv = await calculateInvoice(d, o).catch(() => null); «shadow»
  if (newInv?.total !== oldInv.total) logger.warn({ order: o.id, old: oldInv.total, new: newInv?.total }, 'invoice_shadow_diff'); «shadow»
  return oldInv;
}`,
  },
  java: {
    file: 'InvoiceCalculator.java',
    source: `// InvoiceCalculator.java sau refactor: phụ thuộc đi qua seam, giảm giá là bảng luật
public record Deps( «deps»
    Clock clock,               // trước: LocalDate.now() rải rác 9 chỗ «deps»
    RateClient rates,          // trước: restTemplate.getForObject("https://fx…") giữa hàm «deps»
    CustomerRepo customers) {} // trước: jdbcTemplate.query(...) giữa hàm «deps»

public Invoice calculate(Order o) { «calc»
  Customer cust = deps.customers().get(o.customerId());
  List<Line> lines = computeLines(o, deps.rates());  // làm tròn TỪNG dòng như bản cũ «lines»
  Discount disc = applyDiscounts(RULES, cust, o, lines, LocalDate.now(deps.clock())); «rules»
  Money tax = computeTax(lines, disc); «tax»
  return roundVnd(lines, disc, tax); // không ghi DB, không gửi email «round»
}

// Thứ tự giữ nguyên như 14 nhánh if cũ, kể cả VIP + coupon cộng dồn (ticket BILL-311)
static final List<DiscountRule> RULES = List.of( «rules»
    new VipRule(), new CouponRule(true), new LegacyFreeShip(2019), new SeasonalRule(), «rules»
    new TieredB2B(List.of(new Tier(100, 5), new Tier(500, 8)))); // tính năng mới: 1 dòng «tiered»

public Invoice shadowCalculate(Order o) { «shadow»
  Invoice oldInv = legacy.calculateInvoice(o); // kết quả vẫn trả cho khách «shadow»
  try {
    Invoice newInv = calculate(o); «shadow»
    if (newInv.total() != oldInv.total()) log.warn("invoice_shadow_diff order={} old={} new={}", o.id(), oldInv.total(), newInv.total()); «shadow»
  } catch (Exception e) { log.warn("invoice_shadow_error order={}", o.id(), e); }
  return oldInv;
}`,
  },
  csharp: {
    file: 'InvoiceCalculator.cs',
    source: `// InvoiceCalculator.cs sau refactor: phụ thuộc đi qua seam, giảm giá là bảng luật
public record Deps( «deps»
    TimeProvider Clock,       // trước: DateTime.Now rải rác 9 chỗ «deps»
    IRateClient Rates,        // trước: httpClient.GetAsync("https://fx…") giữa hàm «deps»
    ICustomerRepo Customers); // trước: new SqlCommand(...) giữa hàm «deps»

public async Task<Invoice> CalculateAsync(Order o) «calc»
{
    var cust = await deps.Customers.GetAsync(o.CustomerId);
    var lines = await ComputeLinesAsync(o, deps.Rates);  // làm tròn TỪNG dòng như bản cũ «lines»
    var disc = ApplyDiscounts(Rules, cust, o, lines, deps.Clock.GetLocalNow()); «rules»
    var tax = ComputeTax(lines, disc); «tax»
    return RoundVnd(lines, disc, tax); // không ghi DB, không gửi email «round»
}

// Thứ tự giữ nguyên như 14 nhánh if cũ, kể cả VIP + coupon cộng dồn (ticket BILL-311)
static readonly IDiscountRule[] Rules = [ «rules»
    new VipRule(), new CouponRule(Stack: true), new LegacyFreeShip(Before: 2019), new SeasonalRule(), «rules»
    new TieredB2B([new(100, 5), new(500, 8)]), // tính năng mới: 1 dòng «tiered»
];

public async Task<Invoice> ShadowCalculateAsync(Order o) «shadow»
{
    var oldInv = await legacy.CalculateInvoiceAsync(o); // kết quả vẫn trả cho khách «shadow»
    try
    {
        var newInv = await CalculateAsync(o); «shadow»
        if (newInv.Total != oldInv.Total) log.LogWarning("invoice_shadow_diff {Order} {Old} {New}", o.Id, oldInv.Total, newInv.Total); «shadow»
    }
    catch (Exception e) { log.LogWarning(e, "invoice_shadow_error {Order}", o.Id); }
    return oldInv;
}`,
  },
  rust: {
    file: 'invoice.rs',
    source: `// invoice.rs sau refactor: phụ thuộc đi qua seam, giảm giá là bảng luật
pub struct Deps { «deps»
    pub clock: Arc<dyn Clock>,            // trước: Local::now() rải rác 9 chỗ «deps»
    pub rates: Arc<dyn RateClient>,       // trước: reqwest::get("https://fx…") giữa hàm «deps»
    pub customers: Arc<dyn CustomerRepo>, // trước: sqlx::query(...) giữa hàm «deps»
}

pub async fn calculate_invoice(d: &Deps, o: &Order) -> Result<Invoice, BillingError> { «calc»
    let cust = d.customers.get(&o.customer_id).await?;
    let lines = compute_lines(o, d.rates.as_ref()).await?; // làm tròn TỪNG dòng như bản cũ «lines»
    let disc = apply_discounts(&RULES, &cust, o, &lines, d.clock.now()); «rules»
    let tax = compute_tax(&lines, &disc); «tax»
    Ok(round_vnd(&lines, &disc, tax)) // không ghi DB, không gửi email «round»
}

// Thứ tự giữ nguyên như 14 nhánh if cũ, kể cả VIP + coupon cộng dồn (ticket BILL-311)
static RULES: LazyLock<Vec<Box<dyn DiscountRule>>> = LazyLock::new(|| vec![ «rules»
    Box::new(VipRule), Box::new(CouponRule { stack: true }), Box::new(LegacyFreeShip { before: 2019 }), Box::new(SeasonalRule), «rules»
    Box::new(TieredB2B::new(&[(100, 5), (500, 8)])), // tính năng mới: 1 dòng «tiered»
]);

pub async fn shadow_calculate(d: &Deps, o: &Order) -> Result<Invoice, BillingError> { «shadow»
    let old = legacy::calculate_invoice(d, o).await?; // kết quả vẫn trả cho khách «shadow»
    match calculate_invoice(d, o).await { «shadow»
        Ok(new) if new.total == old.total => {}
        other => tracing::warn!(order = %o.id, old = old.total, new = ?other.map(|i| i.total), "invoice_shadow_diff"), «shadow»
    }
    Ok(old)
}`,
  },
};

const GITLOG = `$ git log --oneline --reverse   # nhánh refactor/invoice, mỗi commit một PR nhỏ
a01 test: golden master 5.000 hoá đơn ẩn danh (chụp hành vi hiện tại)
a02 refactor: Clock làm tham số thay cho time.Now()           (+38 −27)
a03 refactor: CustomerRepo interface thay db.QueryRow         (+61 −40)
a04 refactor: RateClient interface thay http.Get              (+55 −35)
a05 refactor: tách computeLines(), không đổi hành vi          (+130 −121)
a06 refactor: tách computeTax() và roundVND()                 (+142 −137)
a07 refactor: 14 nhánh if giảm giá → bảng rules, cùng thứ tự  (+180 −310)
a08 refactor: tách ghi DB + gửi email ra caller               (+44 −60)
a09 feat: TieredB2B (≥100 sp: 5%, ≥500 sp: 8%) sau flag       (+96 −0)
a10 chore: shadow compare cũ/mới, log invoice_shadow_diff     (+52 −3)
a11 fix(shadow): dòng hoàn trả số lượng âm, thêm ca vào golden (+24 −6)
a12 feat: chuyển sang bản mới qua flag 10% → 100%             (+12 −4)
a13 chore: xoá legacyCalculateInvoice sau 14 ngày             (+0 −812)
`;
const gl = (sha: string) => GITLOG.split('\n').findIndex((l) => l.startsWith(sha)) + 1;
const git = (...shas: string[]) => `git-log.txt:${shas.map(gl).join(',')}`;

/* ---------------- Kịch bản ---------------- */

const ALL_RAW: Record<SK, StripSt> = { db: 'raw', http: 'raw', clock: 'raw', lines: 'raw', disc: 'raw', tax: 'raw', round: 'raw', side: 'raw' };

function build(inputs: InputValues) {
  const approach = inputs.approach === 'rewrite' ? 'rewrite' : 'refactor';
  const shadow = inputs.shadow === undefined ? true : Boolean(inputs.shadow);

  const r = recorder<S>({
    fnSub: '800 dòng · 0 test · 23 người đã sửa',
    strips: { ...ALL_RAW },
    hl: [],
    midTitle: 'Code mới',
    midSub: 'chưa có',
    items: [],
    itemsHl: [],
    safety: [
      { k: 'test', v: '0', tone: 'danger' },
      { k: 'sự cố 6 tháng', v: '4', tone: 'danger' },
      { k: 'hoá đơn / ngày', v: '170.000' },
      { k: 'deadline', v: '2 tuần' },
    ],
    left: { title: 'billing/invoice.go (trích)', tone: 'muted', lines: LEGACY },
    tbl: {
      title: '4 sự cố gần nhất do sửa hàm này',
      head: ['tháng', 'sửa gì', 'hậu quả'],
      rows: [
        ['05', 'thêm mã giảm giá Tết', 'VIP giảm 2 lần'],
        ['08', 'thêm nhánh flash sale', '2.300 hđ giảm sai'],
        ['10', 'đổi VAT 10% → 8%', 'sai đơn có phí ship'],
      ],
      hl: [],
      tone: 'danger',
    },
    status: 'calculateInvoice(): hàm 800 dòng không ai dám đụng',
    tone: 'danger',
    clock: 'Tuần 0',
  });
  const s = r.state;
  const setKV = (k: string, v: string, tone?: Tone) => {
    const i = s.safety.findIndex((x) => x.k === k);
    if (i >= 0) s.safety[i] = { k, v, tone };
    else s.safety.push({ k, v, tone });
  };

  /* ===== Phần chung ===== */
  r.step({
    title: 'Hàm 800 dòng mà ai sửa cũng gây bug',
    note: (
      <>
        <p>
          <code>calculateInvoice</code> viết năm 2017, tính 170.000 hoá đơn mỗi ngày. 23 người đã sửa nó, không ai hiểu hết. Không có test
          nào. 6 tháng qua có 4 sự cố bắt nguồn từ việc sửa hàm này, bảng bên phải là 3 vụ gần nhất.
        </p>
        <p>
          Đây là định nghĩa thực dụng của &quot;legacy code&quot;: không phải code cũ, mà là code <b>không có test</b>, nên mỗi lần sửa là
          một lần đoán.
        </p>
      </>
    ),
    log: log.warn('git log --format=%an billing/invoice.go | sort -u | wc -l → 23'),
  });

  r.step(
    {
      title: 'Bên trong: phụ thuộc cứng và if lồng 6 tầng',
      note: (
        <>
          <p>
            Hàm tự query DB lấy khách hàng, tự gọi HTTP lấy tỷ giá, gọi <code>time.Now()</code> ở 9 chỗ, rồi cuối cùng tự ghi DB và gửi email.
            Ở giữa là 310 dòng giảm giá, 14 nhánh if lồng nhau tới 6 tầng.
          </p>
          <p>
            Vì thế nó <b>không thể</b> gọi trong test: cần DB thật, mạng thật, và kết quả đổi theo ngày chạy. Muốn có test thì trước hết phải
            tạo được chỗ để thay các phụ thuộc này (seam).
          </p>
        </>
      ),
    },
    (s) => {
      s.hl = ['db', 'http', 'clock', 'side'];
      s.left = { title: 'billing/invoice.go (trích)', tone: 'danger', lines: LEGACY.map((l, i) => ({ ...l, k: i === 0 ? undefined : 'hl' })) };
    },
  );

  r.step(
    {
      title: 'Yêu cầu mới: chiết khấu bậc thang cho B2B',
      note: (
        <>
          <p>
            Sales cần chiết khấu theo số lượng cho khách doanh nghiệp: từ 100 sản phẩm giảm 5%, từ 500 giảm 8%. Deadline 2 tuần, hợp đồng với
            khách đã ký.
          </p>
          <p>
            Cách nhanh nhất là thêm nhánh thứ 15 vào khối if. Đó cũng chính là cách đã gây sự cố tháng 08: nhánh mới chen vào giữa làm đổi
            thứ tự áp dụng giảm giá, 2.300 hoá đơn sai trước khi ai đó phát hiện.
          </p>
        </>
      ),
    },
    (s) => {
      s.hl = ['disc'];
      s.tbl.hl = [1];
      s.clock = 'Tuần 0';
      s.status = 'Thêm TieredB2B trong 2 tuần mà không gây sự cố thứ 5';
      s.tone = 'kernel';
    },
  );

  r.step(
    {
      title: approach === 'rewrite' ? 'Đội chọn: viết lại từ đầu' : 'Đội chọn: refactor có lưới an toàn',
      note:
        approach === 'rewrite' ? (
          <>
            <p>
              Lập luận nghe rất hợp lý: &quot;code cũ tệ quá, sửa không nổi, viết lại cho sạch rồi thêm tính năng sau&quot;. Đội có wiki
              spec viết năm 2019 và PO nhớ phần lớn luật giảm giá.
            </p>
            <p>
              Vấn đề: spec mô tả hệ thống <i>nên</i> làm gì. Hàm 800 dòng mô tả hệ thống <i>đang</i> làm gì, và khách hàng, kế toán, hợp
              đồng đã quen với cái đang làm.
            </p>
          </>
        ) : (
          <>
            <p>
              Kế hoạch: (1) chụp hành vi hiện tại bằng test, (2) tạo seam để tách phụ thuộc, (3) đổi cấu trúc từng bước nhỏ, test xanh sau
              mỗi bước, (4) chỉ khi đó mới thêm tính năng, (5) chạy song song cũ/mới trên production trước khi chuyển.
            </p>
            <p>Không bước nào đổi hành vi, trừ bước thêm tính năng, và bước đó tách riêng một commit.</p>
          </>
        ),
    },
    (s) => {
      s.hl = [];
      s.tbl = {
        title: 'Hai cách tiếp cận',
        head: ['', 'viết lại', 'refactor có test'],
        rows: [
          ['giữ hành vi lạ', 'phải tự tìm lại', 'golden test giữ hộ'],
          ['giao tính năng', 'sau khi viết xong', 'giữa chừng'],
          ['dừng giữa chừng', 'mất hết', 'phần đã làm vẫn dùng'],
        ],
        hl: [],
        tone: 'kernel',
      };
      s.status = approach === 'rewrite' ? 'Viết lại InvoiceV2 từ spec' : 'Refactor từng bước, test xanh sau mỗi bước';
    },
  );

  if (approach === 'refactor') {
    /* ===== Refactor ===== */
    r.step(
      {
        title: 'Lấy dữ liệu thật, ẩn danh trước khi đưa vào repo',
        note: (
          <>
            <p>
              Lấy 5.000 đơn từ 90 ngày gần nhất, chọn có chủ đích: mọi loại khách (VIP, B2B, khách trước 2019), mọi loại coupon, 6 loại tiền
              tệ, đơn có hàng hoàn trả. Tên, email, mã số thuế, địa chỉ được thay bằng hash có muối; số tiền và cấu trúc giữ nguyên.
            </p>
            <p>
              Dữ liệu thật quan trọng vì nó chứa những ca không ai nghĩ ra khi viết test tay. Ẩn danh vì testdata nằm trong git, và git thì
              ai cũng clone được.
            </p>
          </>
        ),
        code: 'golden:@load',
        log: log.app('export 5.000 orders · 6 currencies · PII hashed (sha256+salt) · 3,1 MB jsonl'),
      },
      (s) => {
        s.tbl = {
          title: 'Mẫu 5.000 đơn (testdata/invoices_anon.jsonl)',
          head: ['nhóm', 'số đơn', 'vì sao chọn'],
          rows: [
            ['VIP + coupon', '600', 'nhánh lồng sâu nhất'],
            ['khách trước 2019', '400', 'luật cũ chưa ai nhớ'],
            ['USD / JPY / …', '900', 'quy đổi + làm tròn'],
          ],
          hl: [],
          tone: 'app',
        };
        s.safety = [
          { k: 'test', v: '0 (đang dựng)', tone: 'kernel' },
          { k: 'deadline', v: '2 tuần' },
        ];
        s.clock = 'Tuần 1 · T2';
      },
    );

    r.step(
      {
        title: 'Seam đầu tiên: đồng hồ thành tham số',
        note: (
          <>
            <p>
              Golden test phải tất định, mà hàm gọi <code>time.Now()</code> ở 9 chỗ. Thay đổi nhỏ nhất có thể: thêm tham số{' '}
              <code>Clock</code>, chỗ gọi cũ truyền đồng hồ thật, test truyền đồng hồ cố định. Dùng tính năng refactor của IDE (Change
              Signature) chứ không gõ tay.
            </p>
            <p>
              Đây là thay đổi <b>trước khi có test</b>, nên phải nhỏ, máy móc và review được bằng mắt trong 5 phút: +38 −27 dòng, không đụng
              tới logic.
            </p>
          </>
        ),
        code: git('a02'),
        log: log.app('a02 refactor: Clock làm tham số thay cho time.Now() (+38 −27)'),
      },
      (s) => {
        s.strips.clock = 'seam';
        s.hl = ['clock'];
        s.items = [{ name: 'Clock', sub: 'interface · seam', tone: 'kernel' }];
        s.itemsHl = [0];
        s.midSub = 'seam và hàm tách ra';
      },
    );

    r.step(
      {
        title: 'Seam cho DB và HTTP',
        note: (
          <>
            <p>
              Tương tự cho <code>db.QueryRow</code> và <code>http.Get</code>: bọc vào interface <code>CustomerRepo</code>,{' '}
              <code>RateClient</code>. Bản thật vẫn chạy đúng câu SQL và URL cũ; test dùng fixture trong RAM và bảng tỷ giá cố định.
            </p>
            <p>
              Seam là chỗ mà ta đổi được hành vi mà <b>không sửa code ở chỗ đó</b>. Không cần framework DI: một tham số kiểu interface là đủ
              (bài <a href="#/lesson/layered-architecture">Kiến trúc phân lớp</a>).
            </p>
          </>
        ),
        code: 'invoice:@deps',
        log: log.app('a03 CustomerRepo (+61 −40) · a04 RateClient (+55 −35)'),
      },
      (s) => {
        s.strips.db = 'seam';
        s.strips.http = 'seam';
        s.hl = ['db', 'http'];
        s.items = [
          { name: 'Clock', sub: 'interface · seam', tone: 'kernel' },
          { name: 'CustomerRepo', sub: 'interface · seam', tone: 'hw' },
          { name: 'RateClient', sub: 'interface · seam', tone: 'net' },
        ];
        s.itemsHl = [1, 2];
        s.clock = 'Tuần 1 · T3';
      },
    );

    r.step(
      {
        title: 'Chạy golden: chụp output hiện tại',
        note: (
          <>
            <p>
              Chạy 5.000 đơn qua hàm <b>cũ</b> (giờ đã có seam), ghi từng kết quả ra <code>invoices.golden</code>, kể cả các đơn trả lỗi. Chạy
              thêm lần thứ hai: nếu hai lần khác nhau thì vẫn còn nguồn bất định (map không thứ tự, random) phải tìm.
            </p>
            <p>
              Test này không khẳng định gì là <b>đúng</b>. Nó chỉ khẳng định &quot;giống hệt như trước&quot;. Tên gọi: characterization test
              hay golden master hay approval test.
            </p>
          </>
        ),
        code: 'golden:@seam,@run,@snapshot,@update',
        log: log.ok('go test -run Golden -update · 5.000 cases recorded · run 2: identical · 1,9s'),
      },
      (s) => {
        s.hl = [];
        s.itemsHl = [];
        setKV('test', 'golden 5.000', 'ok');
        setKV('khớp', '5.000 / 5.000', 'ok');
        s.left = {
          title: 'testdata/invoices.golden (trích)',
          tone: 'ok',
          lines: [
            { t: 'o-10293  total=1.249.000  disc=VIP10+CP5  vat=8%' },
            { t: 'o-10294  total=   87.320  disc=-          vat=10%' },
            { t: 'o-10295  total=2.180.003  disc=LEGACY_SHIP vat=8%' },
            { t: 'o-10296  ERR customer suspended' },
            { t: '… 4.996 dòng nữa' },
          ],
        };
        s.status = 'Lưới an toàn đầu tiên: 5.000 ca chạy 1,9 giây';
        s.tone = 'ok';
      },
    );

    r.step(
      {
        title: 'Golden lộ ra hành vi lạ: giữ nguyên',
        note: (
          <>
            <p>
              Đọc golden thấy 3 điều không có trong spec: làm tròn <b>từng dòng</b> chứ không phải tổng (lệch 1–3 đồng), khách tạo trước 2019
              được miễn phí ship, VIP và coupon <b>cộng dồn</b> thay vì lấy mức cao hơn.
            </p>
            <p>
              Cái thứ ba trông như bug. Nhưng lúc này <b>không sửa</b>: sửa bug trong lúc refactor là trộn đổi hành vi vào đổi cấu trúc, golden
              sẽ đỏ và không ai phân biệt được đỏ vì refactor sai hay vì cố ý. Ghi ticket BILL-311, hỏi sales sau: hoá ra 40 khách VIP đã được
              hứa đúng điều này.
            </p>
          </>
        ),
      },
      (s) => {
        s.tbl = {
          title: 'Hành vi lạ tìm thấy trong golden',
          head: ['hành vi', 'số đơn', 'làm gì'],
          rows: [
            ['làm tròn từng dòng', '31%', 'giữ nguyên'],
            ['khách < 2019 miễn ship', '2,1%', 'giữ nguyên'],
            ['VIP + coupon cộng dồn', '0,4%', 'giữ, ticket BILL-311'],
          ],
          hl: [2],
          tone: 'kernel',
        };
        s.hl = ['round', 'disc'];
      },
    );

    r.step(
      {
        title: 'Lưới có bắt được lỗi không? Thử phá cố ý',
        note: (
          <>
            <p>
              Test chưa từng đỏ thì chưa biết nó có tác dụng. Thử đổi <code>&gt;= 2019</code> thành <code>&gt; 2019</code> trong luật miễn ship:
              golden đỏ 212 ca. Thử xoá một dòng làm tròn: đỏ 1.540 ca. Revert cả hai.
            </p>
            <p>
              Đo coverage của golden: 91% dòng. Phần còn thiếu là 2 nhánh xử lý tiền tệ hiếm (KRW, SGD) và nhánh khách bị khoá. Thêm 30 ca
              viết tay cho các nhánh đó trước khi đụng vào code.
            </p>
          </>
        ),
        code: 'golden:@compare',
        log: log.warn('mutation: ">= 2019" → "> 2019" · golden FAIL 212/5.000 · reverted'),
      },
      (s) => {
        s.hl = [];
        setKV('test', 'golden 5.030', 'ok');
        setKV('coverage', '91% → 97%', 'ok');
        setKV('khớp', '5.030 / 5.030', 'ok');
        s.clock = 'Tuần 1 · T4';
      },
    );

    r.step(
      {
        title: 'Bước nhỏ: tách computeLines(), chạy test, commit',
        note: (
          <>
            <p>
              Chọn đoạn 120 dòng tính dòng hàng, dùng Extract Function của IDE. Chạy golden (2 giây): xanh. Commit ngay với message{' '}
              <code>refactor: … không đổi hành vi</code>.
            </p>
            <p>
              Nhịp làm việc là vài phút một vòng: sửa nhỏ → test → commit. Mỗi commit là một điểm lùi an toàn. Không gom 5 bước rồi mới chạy
              test.
            </p>
          </>
        ),
        code: git('a05'),
        log: log.ok('a05 refactor: tách computeLines() · golden 5.030/5.030 · commit'),
      },
      (s) => {
        s.strips.lines = 'moved';
        s.hl = ['lines'];
        s.items = [...s.items, { name: 'computeLines()', sub: '120 dòng · thuần', tone: 'app' }];
        s.itemsHl = [3];
        setKV('commit', '5 (≤ 200 dòng)');
      },
    );

    r.step(
      {
        title: 'Tách thuế và làm tròn',
        note: (
          <>
            <p>
              Tiếp tục: <code>computeTax()</code>, <code>roundVND()</code>. Mỗi hàm tách ra giờ là hàm thuần (vào số, ra số), viết unit test
              riêng được: 18 test cho thuế, 9 test cho làm tròn, kể cả ca &quot;làm tròn từng dòng&quot; lạ kia, để nó được ghi lại thành tài
              liệu sống.
            </p>
            <p>Reviewer duyệt mỗi PR trong 10–15 phút, vì diff chỉ là di chuyển code.</p>
          </>
        ),
        code: 'invoice:@tax,@round',
        log: log.ok('a06 refactor: computeTax + roundVND · golden ✓ · unit 27 ✓'),
      },
      (s) => {
        s.strips.tax = 'moved';
        s.strips.round = 'moved';
        s.hl = ['tax', 'round'];
        s.items = [...s.items, { name: 'computeTax()', sub: '18 unit test', tone: 'app' }, { name: 'roundVND()', sub: '9 unit test', tone: 'app' }];
        s.itemsHl = [4, 5];
        setKV('commit', '6 (≤ 200 dòng)');
        setKV('unit test', '27', 'ok');
        s.clock = 'Tuần 1 · T5';
      },
    );

    r.step(
      {
        title: 'Một bước đỏ: revert, đừng debug',
        note: (
          <>
            <p>
              Thử tách khối giảm giá thành nhiều hàm cùng lúc: golden đỏ 37 ca. Nguyên nhân là một biến <code>d</code> bị dùng lại giữa hai
              nhánh, tách ra làm đổi thứ tự cộng.
            </p>
            <p>
              Cách xử lý: <code>git checkout .</code>, quay về commit xanh gần nhất, làm lại với bước nhỏ hơn. Bước nhỏ khiến việc lùi gần
              như miễn phí; ngồi debug một thay đổi lớn đang đỏ mới là chỗ tốn thời gian.
            </p>
          </>
        ),
        code: 'golden:@compare',
        log: log.warn('golden FAIL 37/5.030 · git checkout . · back to a06'),
      },
      (s) => {
        s.strips.disc = 'bad';
        s.hl = ['disc'];
        setKV('khớp', '4.993 / 5.030', 'danger');
        s.status = 'Đỏ 37 ca → quay về commit xanh, làm lại bước nhỏ hơn';
        s.tone = 'danger';
      },
    );

    r.step(
      {
        title: '14 nhánh if → bảng luật có thứ tự',
        note: (
          <>
            <p>
              Làm lại theo từng nhánh: mỗi nhánh if thành một <code>DiscountRule</code> có hàm <code>Applies</code> và <code>Apply</code>,
              xếp trong một danh sách <b>đúng thứ tự cũ</b>. Cả luật VIP + coupon cộng dồn cũng thành một rule, có comment trỏ BILL-311.
            </p>
            <p>
              310 dòng if lồng còn 180 dòng phẳng, mỗi luật đọc được riêng. Golden xanh 5.030/5.030 sau từng nhánh chuyển sang.
            </p>
          </>
        ),
        code: 'invoice:@rules',
        log: log.ok('a07 refactor: 14 if → rules table · golden 5.030/5.030 ✓'),
      },
      (s) => {
        s.strips.disc = 'moved';
        s.hl = ['disc'];
        s.items = [...s.items, { name: 'discountRules[14]', sub: 'bảng · đúng thứ tự cũ', tone: 'dns' }];
        s.itemsHl = [6];
        setKV('khớp', '5.030 / 5.030', 'ok');
        setKV('commit', '7 (≤ 200 dòng)');
        s.status = 'Cấu trúc đã đổi, hành vi chưa đổi một đồng';
        s.tone = 'ok';
        s.clock = 'Tuần 2 · T1';
      },
    );

    r.step(
      {
        title: 'Tách side effect: phần tính giờ là hàm thuần',
        note: (
          <>
            <p>
              Bước refactor cuối: chuyển <code>UPDATE invoices</code> và gửi email ra caller. <code>CalculateInvoice</code> giờ chỉ đọc
              qua seam và trả kết quả, không ghi gì. Hàm gốc còn 62 dòng.
            </p>
            <p>
              Điều này mở khoá bước tiếp theo: chạy bản mới song song trên production mà không sợ nó ghi DB hay gửi email lần thứ hai.
            </p>
          </>
        ),
        code: 'invoice:@calc,@round',
        log: log.ok('a08 refactor: side effects → caller · calculateInvoice 62 lines'),
      },
      (s) => {
        s.strips.side = 'moved';
        s.hl = ['side'];
        s.fnSub = '62 dòng · gọi 4 hàm · 0 side effect';
        setKV('commit', '8 (≤ 200 dòng)');
        s.tbl = {
          title: 'Trước / sau refactor',
          head: ['', 'trước', 'sau'],
          rows: [
            ['dòng hàm chính', '800', '62'],
            ['test', '0', 'golden 5.030 + 27 unit'],
            ['PR lớn nhất', '-', '180 dòng'],
          ],
          hl: [],
          tone: 'ok',
        };
      },
    );

    r.step(
      {
        title: 'Bây giờ mới thêm tính năng: 1 rule, 1 commit riêng',
        note: (
          <>
            <p>
              <code>TieredB2B</code> là một rule mới cuối bảng, 96 dòng kể cả 11 unit test (99, 100, 499, 500 sản phẩm…). Commit message là{' '}
              <code>feat:</code>, tách khỏi mọi commit <code>refactor:</code>. Nó nằm sau feature flag (bài{' '}
              <a href="#/lesson/feature-flags">Feature flag</a>), mặc định tắt.
            </p>
            <p>
              Golden vẫn xanh: các đơn cũ không có ai mua tới 100 sản phẩm qua kênh B2B mới, và flag tắt. Nếu golden đỏ ở đây, đó là dấu hiệu
              rule mới đụng vào đơn không nên đụng.
            </p>
          </>
        ),
        code: 'invoice:@tiered',
        log: log.ok('a09 feat: TieredB2B behind flag tiered-b2b · unit 11 ✓ · golden ✓'),
      },
      (s) => {
        s.hl = [];
        s.tbl.hl = [];
        s.items = [...s.items, { name: 'TieredB2B', sub: 'tính năng mới · flag', tone: 'ok' }];
        s.itemsHl = [7];
        setKV('commit', '9 (≤ 200 dòng)');
        setKV('unit test', '38', 'ok');
      },
    );

    if (shadow) {
      r.step(
        {
          title: 'Shadow: chạy cả hai trên production, so kết quả',
          note: (
            <>
              <p>
                Golden chỉ phủ 5.030 đơn đã chọn. Production có 170.000 đơn mỗi ngày. Deploy <code>ShadowCalculate</code>: khách vẫn nhận kết
                quả của hàm <b>cũ</b>; hàm mới chạy kèm, chỉ so tổng tiền và log khác biệt. Flag TieredB2B tắt trong lúc so.
              </p>
              <p>Chi phí: CPU tính hoá đơn tăng gấp đôi (từ 4 ms lên 8 ms mỗi đơn), chấp nhận được trong 1–2 tuần.</p>
            </>
          ),
          code: 'invoice:@shadow',
          log: log.app('a10 shadow compare on · old result served · metric invoice_shadow_diff_total'),
        },
        (s) => {
          s.hl = [];
          s.itemsHl = [];
          setKV('shadow', 'đang chạy', 'kernel');
          s.clock = 'Tuần 2 · T3';
          s.status = 'Khách nhận kết quả cũ; bản mới chạy kèm và bị so';
          s.tone = 'kernel';
        },
      );

      r.step(
        {
          title: 'Ngày 1: 0,04% lệch, golden không có ca này',
          note: (
            <>
              <p>
                68 trên 170.000 hoá đơn lệch. Tất cả là đơn có <b>dòng hoàn trả</b> (số lượng âm): hàm cũ áp giảm giá cả lên số âm, hàm mới bỏ
                qua dòng âm do một điều kiện <code>qty &gt; 0</code> lọt vào lúc tách computeLines. Mẫu 5.000 đơn không có đơn hoàn trả nào.
              </p>
              <p>Thêm 20 đơn hoàn trả vào golden (giờ đỏ đúng 20 ca), sửa, golden xanh, deploy lại. Không khách nào bị ảnh hưởng.</p>
            </>
          ),
          code: git('a11'),
          log: log.warn('invoice_shadow_diff 68/170.000 (0,04%) · all with qty < 0'),
        },
        (s) => {
          s.strips.lines = 'bad';
          s.hl = ['lines'];
          setKV('shadow lệch', '0,04%', 'danger');
          s.tbl = {
            title: 'Log invoice_shadow_diff (ngày 1)',
            head: ['đơn', 'cũ', 'mới'],
            rows: [
              ['o-88120 (hoàn 2 sp)', '1.180.000', '1.204.000'],
              ['o-88341 (hoàn 1 sp)', '412.500', '418.000'],
              ['… 66 đơn nữa', 'qty < 0', 'qty < 0'],
            ],
            hl: [0, 1],
            tone: 'danger',
          };
          s.status = 'Shadow bắt được lỗi trước khi khách thấy';
          s.tone = 'danger';
        },
      );

      r.step(
        {
          title: '7 ngày 0 khác biệt → chuyển dần, xoá code cũ',
          note: (
            <>
              <p>
                Sau bản sửa, 7 ngày liên tiếp 0 khác biệt trên 1,2 triệu hoá đơn. Chuyển sang trả kết quả của hàm mới qua flag: 10% → 50% →
                100% trong 3 ngày, rồi bật TieredB2B cho khách B2B.
              </p>
              <p>Giữ hàm cũ thêm 14 ngày để lùi được, rồi xoá 812 dòng trong một commit riêng.</p>
            </>
          ),
          code: git('a12', 'a13'),
          log: log.ok('7d · invoice_shadow_diff 0/1.2M · cutover 100% · tiered-b2b on'),
        },
        (s) => {
          s.strips.lines = 'moved';
          s.hl = [];
          setKV('shadow lệch', '0 / 1,2 triệu', 'ok');
          setKV('shadow', 'xong', 'ok');
          s.clock = 'Tuần 4';
          s.status = 'TieredB2B lên production, 0 hoá đơn sai';
          s.tone = 'ok';
        },
      );
    } else {
      r.step(
        {
          title: 'Golden xanh, deploy thẳng',
          note: (
            <>
              <p>
                Golden 5.030/5.030, 38 unit test xanh, review đủ. Deploy, bật TieredB2B cho khách B2B. Không có lỗi nào trên dashboard: hoá đơn
                lệch vài chục nghìn đồng không làm request lỗi.
              </p>
              <p>Golden chỉ chứng minh &quot;giống cũ <i>trên 5.030 đơn đã chọn</i>&quot;. Phần còn lại của production chưa ai so.</p>
            </>
          ),
          code: git('a12'),
          log: log.app('deploy billing · new calculateInvoice 100% · tiered-b2b on'),
        },
        (s) => {
          s.hl = [];
          s.itemsHl = [];
          s.clock = 'Tuần 2 · T3';
          s.status = 'Đã chuyển sang bản mới, chưa so trên dữ liệu production';
          s.tone = 'kernel';
        },
      );

      r.step(
        {
          title: 'Tuần sau: kế toán thấy 480 hoá đơn lệch',
          note: (
            <>
              <p>
                Đối soát cuối tuần: 480 hoá đơn có <b>dòng hoàn trả</b> (số lượng âm) lệch vài nghìn tới vài chục nghìn đồng. Hàm cũ áp giảm giá
                cả lên số âm; hàm mới bỏ qua dòng âm do một điều kiện lọt vào lúc tách computeLines. Mẫu golden không có đơn hoàn trả nào.
              </p>
              <p>Hoá đơn điện tử đã phát hành phải lập hoá đơn điều chỉnh, mất 3 ngày công kế toán.</p>
            </>
          ),
          log: log.warn('recon: 480 invoices mismatch · all with qty < 0 · not in golden set'),
        },
        (s) => {
          s.strips.lines = 'bad';
          s.hl = ['lines'];
          setKV('hoá đơn sai', '480', 'danger');
          s.tbl = {
            title: 'Đối soát cuối tuần',
            head: ['đơn', 'đúng (cũ)', 'đã phát hành'],
            rows: [
              ['o-88120 (hoàn 2 sp)', '1.180.000', '1.204.000'],
              ['o-88341 (hoàn 1 sp)', '412.500', '418.000'],
              ['… 478 đơn nữa', 'qty < 0', 'qty < 0'],
            ],
            hl: [0, 1],
            tone: 'danger',
          };
          s.clock = 'Tuần 3';
          s.status = 'Golden xanh vẫn lọt lỗi: mẫu thiếu ca hoàn trả';
          s.tone = 'danger';
        },
      );

      r.step(
        {
          title: 'Golden phủ mẫu bạn chọn, shadow phủ production',
          note: (
            <>
              <p>
                Thêm 20 đơn hoàn trả vào golden, sửa, deploy. Bài học: characterization test tốt tới đâu cũng chỉ bằng mẫu dữ liệu. Với code
                tính tiền, một tuần chạy song song cũ/mới trên production (shadow, dark launch) rẻ hơn nhiều so với một đợt hoá đơn điều chỉnh.
              </p>
              <p>Bật Inputs &quot;So sánh song song&quot; để xem cùng lỗi này bị bắt ở ngày 1, trước khi khách nào nhận hoá đơn sai.</p>
            </>
          ),
          code: git('a11'),
        },
        (s) => {
          s.strips.lines = 'moved';
          s.hl = [];
          s.status = 'Sửa xong, thêm ca hoàn trả vào golden';
          s.tone = 'kernel';
        },
      );
    }
  } else {
    /* ===== Viết lại ===== */
    r.step(
      {
        title: 'Spec có 9 luật, code có 14 nhánh',
        note: (
          <>
            <p>
              Đội đối chiếu wiki spec với khối if: spec mô tả 9 luật giảm giá, code có 14 nhánh. 5 nhánh thừa không ai giải thích được; người
              viết đã nghỉ việc từ 2020. Kết luận nhanh: &quot;chắc là code chết&quot;, không đưa vào bản mới.
            </p>
            <p>
              Đây là hàng rào của Chesterton: chưa biết vì sao hàng rào ở đó thì đừng dỡ. Muốn biết một nhánh có chạy không, đo (log, coverage
              trên production, golden master) chứ không đoán.
            </p>
          </>
        ),
      },
      (s) => {
        s.safety = [
          { k: 'test', v: '0', tone: 'danger' },
          { k: 'deadline', v: '2 tuần' },
        ];
        s.hl = ['disc'];
        s.tbl = {
          title: 'Spec 2019 so với code đang chạy',
          head: ['', 'spec', 'code'],
          rows: [
            ['luật giảm giá', '9', '14 nhánh'],
            ['làm tròn', 'trên tổng', 'từng dòng'],
            ['phí ship khách cũ', '30.000 ₫', '(nhánh l.412)'],
          ],
          hl: [0],
          tone: 'kernel',
        };
        s.clock = 'Tuần 0';
      },
    );

    r.step(
      {
        title: 'Ba tuần viết InvoiceV2 từ spec',
        note: (
          <>
            <p>
              Đội viết <code>InvoiceV2</code>: kiến trúc sạch, DiscountEngine theo strategy, 1.400 dòng, 120 unit test xanh. Mọi test viết
              theo wiki spec 2019 và lời PO kể.
            </p>
            <p>
              120 test xanh chỉ chứng minh code mới đúng với <b>spec</b>. Chưa có gì chứng minh nó giống <b>hệ thống đang chạy</b>, vì không
              ai chụp lại hành vi của hàm cũ.
            </p>
          </>
        ),
      },
      (s) => {
        s.midTitle = 'InvoiceV2 (viết lại)';
        s.midSub = '1.400 dòng · theo spec 2019';
        s.items = [
          { name: 'InvoiceV2.calculate()', sub: 'điểm vào', tone: 'app' },
          { name: 'DiscountEngine', sub: '9 strategy', tone: 'dns' },
          { name: 'TaxService', sub: 'VAT 8% / 10%', tone: 'app' },
          { name: 'Rounding', sub: 'làm tròn tổng', tone: 'app' },
          { name: 'ShippingFee', sub: 'theo spec', tone: 'app' },
          { name: 'TieredB2B', sub: 'tính năng mới', tone: 'ok' },
        ];
        setKV('test', '120 (theo spec)', 'kernel');
        s.clock = 'Tuần 3';
        s.left = {
          title: 'wiki/billing-spec-2019.md (trích)',
          tone: 'muted',
          lines: [
            { t: '- Tổng tiền làm tròn tới đồng.' },
            { t: '- VIP giảm 10%. Coupon không cộng dồn với VIP:' },
            { t: '  lấy mức giảm cao hơn.' },
            { t: '- Phí ship 30.000 ₫, miễn phí từ 500.000 ₫.' },
          ],
        };
      },
    );

    r.step(
      {
        title: 'Trong lúc đó, hàm cũ vẫn phải sửa',
        note: (
          <>
            <p>
              3 tuần viết lại, production không đứng yên: 2 hotfix vào hàm cũ (đổi thuế suất cho một nhóm hàng, sửa mã giảm giá Black
              Friday). Mỗi thay đổi phải làm lại trong InvoiceV2, và không có gì kiểm hai bản còn khớp nhau.
            </p>
            <p>Hai codebase cùng làm một việc là cái bẫy chính của big rewrite: bản mới phải đuổi theo một đích đang chạy.</p>
          </>
        ),
        log: log.warn('hotfix billing/invoice.go ×2 during rewrite · port to InvoiceV2: manual'),
      },
      (s) => {
        s.hl = ['tax', 'disc'];
        setKV('hotfix phải port', '2', 'danger');
      },
    );

    r.step(
      {
        title: 'PR 3.000 dòng: review không nổi',
        note: (
          <>
            <p>
              PR cuối: +1.400 dòng code mới, +1.600 dòng test, xoá đường gọi hàm cũ. Hai reviewer mở ra, xem 20 phút, comment về tên biến, rồi
              approve. Không ai so được 310 dòng if cũ với 9 strategy mới bằng mắt.
            </p>
            <p>PR lớn không được review kỹ hơn; nó được review <b>ít</b> hơn, vì người review cũng bỏ cuộc.</p>
          </>
        ),
        log: log.warn('PR #2207 · +3.012 −15 · 2 approvals · 14 comments (naming)'),
      },
      (s) => {
        s.hl = [];
        setKV('PR lớn nhất', '3.012 dòng', 'danger');
        s.status = 'Mọi rủi ro dồn vào một lần chuyển';
        s.tone = 'danger';
      },
    );

    r.step(
      {
        title: 'Làm sao biết V2 giống bản cũ?',
        note: shadow ? (
          <>
            <p>
              Trước khi chuyển, tech lead đòi một phép đo: chạy V2 song song với hàm cũ trên production (shadow). Khách vẫn nhận kết quả cũ,
              V2 tính kèm và chỉ log khác biệt, không ghi DB, không gửi email.
            </p>
            <p>Đây là quyết định đúng. Nhưng nó được đưa ra ở tuần 4, sau khi đã viết xong 1.400 dòng.</p>
          </>
        ) : (
          <>
            <p>
              Câu trả lời của đội: 120 unit test xanh, QA kiểm tay 50 đơn trên staging trong 2 ngày, PO duyệt. 50 đơn trên staging là dữ liệu
              do QA tự tạo, theo spec.
            </p>
            <p>Không ai so V2 với output thật của hàm cũ, trên dữ liệu thật.</p>
          </>
        ),
        code: shadow ? 'invoice:@shadow' : undefined,
      },
      (s) => {
        if (shadow) setKV('shadow', 'chuẩn bị', 'kernel');
        else setKV('QA tay', '50 đơn', 'kernel');
        s.status = shadow ? 'Chạy song song trước khi chuyển' : 'Chuyển dựa trên test theo spec và QA tay';
        s.tone = 'kernel';
      },
    );

    if (shadow) {
      r.step(
        {
          title: 'Shadow ngày 1: 31% hoá đơn lệch',
          note: (
            <>
              <p>
                May là đội chạy shadow trước khi chuyển: khách vẫn nhận kết quả cũ, V2 chạy kèm và bị so. Ngày đầu, <b>31%</b> hoá đơn lệch.
                Nguyên nhân: hàm cũ làm tròn từng dòng, V2 làm tròn tổng theo spec. Lệch 1–3 đồng nhưng hoá đơn điện tử không được lệch đồng
                nào.
              </p>
              <p>Sửa Rounding cho giống hàm cũ (tức là bỏ spec).</p>
            </>
          ),
          code: 'invoice:@shadow',
          log: log.warn('invoice_shadow_diff 52.700/170.000 (31%) · rounding'),
        },
        (s) => {
          s.hl = ['round'];
          s.itemsHl = [3];
          setKV('shadow lệch', '31%', 'danger');
          s.tbl = {
            title: 'Shadow: V2 lệch hàm cũ',
            head: ['tuần', 'lệch', 'nguyên nhân'],
            rows: [['4', '31%', 'làm tròn từng dòng']],
            hl: [0],
            tone: 'danger',
          };
          s.clock = 'Tuần 4';
        },
      );

      r.step(
        {
          title: 'Sửa xong lại lệch: 2,1% rồi 0,4%',
          note: (
            <>
              <p>
                Còn 2,1%: khách tạo trước 2019 được miễn phí ship, một if ở dòng 412 không ai nhớ. Sửa. Còn 0,4%: VIP và coupon cộng dồn, ngược
                với spec. Hỏi sales: 40 khách VIP đã được hứa đúng như vậy, phải giữ.
              </p>
              <p>
                Mỗi vòng là: đọc log khác biệt, mở hàm cũ ra đọc, sửa V2, deploy, chờ một ngày dữ liệu. Đội đang làm characterization test,
                chỉ là làm trên production, chậm và đắt.
              </p>
            </>
          ),
          log: log.warn('week 5: diff 2,1% (legacy free ship) · week 6: diff 0,4% (VIP+coupon stack)'),
        },
        (s) => {
          s.hl = ['disc'];
          s.itemsHl = [1, 4];
          setKV('shadow lệch', '0,4%', 'danger');
          s.tbl.rows = [
            ['4', '31%', 'làm tròn từng dòng'],
            ['5', '2,1%', 'khách < 2019 miễn ship'],
            ['6', '0,4%', 'VIP + coupon cộng dồn'],
          ];
          s.tbl.hl = [1, 2];
          s.clock = 'Tuần 6';
        },
      );

      r.step(
        {
          title: 'Tuần 7: vẫn 0,04%, tính năng chưa ship',
          note: (
            <>
              <p>
                Còn 0,04%: đơn có dòng hoàn trả số lượng âm. Deadline 2 tuần đã thành 7 tuần, TieredB2B vẫn chưa tới tay khách, sales phải xin
                lùi hợp đồng.
              </p>
              <p>
                Shadow đã cứu đội khỏi một sự cố lớn. Nhưng nếu bắt đầu bằng golden master trên hàm cũ, 3 trong 4 hành vi lạ này đã lộ ra ở
                tuần 1, trước khi viết dòng code mới nào.
              </p>
            </>
          ),
          log: log.warn('week 7: diff 0,04% (qty < 0) · TieredB2B not shipped · +5 weeks late'),
        },
        (s) => {
          s.hl = ['lines'];
          s.itemsHl = [];
          setKV('shadow lệch', '0,04%', 'danger');
          setKV('trễ', '5 tuần', 'danger');
          s.tbl.rows = [
            ['5', '2,1%', 'khách < 2019 miễn ship'],
            ['6', '0,4%', 'VIP + coupon cộng dồn'],
            ['7', '0,04%', 'dòng hoàn trả qty < 0'],
          ];
          s.tbl.hl = [2];
          s.clock = 'Tuần 7';
          s.status = 'Không sự cố, nhưng trễ 5 tuần và vẫn chưa xong';
          s.tone = 'kernel';
        },
      );
    } else {
      r.step(
        {
          title: 'Cutover thứ 2: V2 thay hàm cũ',
          note: (
            <>
              <p>
                120 test xanh, PR đã approve. Thứ 2, deploy V2 thay toàn bộ hàm cũ. Dashboard không đỏ: hoá đơn sai vài đồng không làm request
                lỗi. Error rate 0%.
              </p>
              <p>Đây là điểm nguy hiểm của sai lệch nghiệp vụ: hệ thống &quot;khoẻ&quot; theo mọi metric kỹ thuật.</p>
            </>
          ),
          log: log.app('deploy billing · InvoiceV2 100% · error rate 0%'),
        },
        (s) => {
          s.clock = 'Tuần 4 · T2';
          s.status = 'V2 phục vụ 100% hoá đơn';
          s.tone = 'kernel';
        },
      );

      r.step(
        {
          title: 'Thứ 4: kế toán và CSKH cùng báo',
          note: (
            <>
              <p>
                31% hoá đơn lệch 1–3 đồng so với số tiền khách đã thanh toán (làm tròn tổng thay vì từng dòng). 2,1% khách cũ bị tính phí ship
                30.000 ₫ mà trước giờ được miễn: 1.900 ticket CSKH. 40 khách VIP mất ưu đãi cộng dồn đã được hứa.
              </p>
              <p>Cả ba đều &quot;đúng spec&quot;. Spec không phải là hệ thống.</p>
            </>
          ),
          log: log.warn('recon: 31% invoices off by 1–3₫ · 1.900 tickets "phí ship" · VIP complaints'),
        },
        (s) => {
          s.hl = ['round', 'disc'];
          s.itemsHl = [1, 3, 4];
          setKV('hoá đơn lệch', '31%', 'danger');
          setKV('ticket CSKH', '1.900', 'danger');
          s.tbl = {
            title: 'Hành vi thật mà spec không ghi',
            head: ['hành vi cũ', 'V2 làm', 'đơn bị ảnh hưởng'],
            rows: [
              ['làm tròn từng dòng', 'làm tròn tổng', '31%'],
              ['khách < 2019 miễn ship', 'tính 30.000 ₫', '2,1%'],
              ['VIP + coupon cộng dồn', 'lấy mức cao', '0,4%'],
            ],
            hl: [0, 1, 2],
            tone: 'danger',
          };
          s.clock = 'Tuần 4 · T4';
          s.status = 'Sự cố: hoá đơn sai trên production';
          s.tone = 'danger';
        },
      );

      r.step(
        {
          title: 'Rollback, 3 ngày đối soát',
          note: (
            <>
              <p>
                Rollback về hàm cũ. Kế toán mất 3 ngày lập hoá đơn điều chỉnh, CSKH hoàn phí ship cho 1.900 khách. V2 bị xếp lại, tính năng B2B
                vẫn chưa ship.
              </p>
              <p>
                Postmortem: không ai làm sai việc của mình. Cách tiếp cận sai: thay một hệ thống mà không có cách nào đo &quot;có giống cái cũ
                không&quot;.
              </p>
            </>
          ),
          log: log.app('rollback billing → legacy calculateInvoice · 3 days reconciliation'),
        },
        (s) => {
          s.hl = [];
          s.itemsHl = [];
          s.midSub = 'đã rollback · xếp lại';
          s.clock = 'Tuần 5';
        },
      );
    }

    r.step(
      {
        title: 'Cách an toàn hơn: refactor có lưới',
        note: (
          <>
            <p>
              Cùng mục tiêu, đổi thứ tự: chụp hành vi hàm cũ bằng golden master trên dữ liệu thật trước, tạo seam, đổi cấu trúc từng bước nhỏ
              với test xanh sau mỗi bước, thêm tính năng như một commit riêng, rồi shadow trước khi chuyển.
            </p>
            <p>Đổi Inputs sang &quot;Refactor có test&quot; để xem cùng hàm này đi qua 13 commit nhỏ và giao tính năng ở tuần 2.</p>
          </>
        ),
        code: 'golden:@load,@snapshot,@compare',
      },
      (s) => {
        s.tbl = {
          title: 'Hai cách tiếp cận',
          head: ['', 'viết lại', 'refactor có test'],
          rows: [
            ['giữ hành vi lạ', 'tìm lại trên prod', 'golden giữ hộ'],
            ['giao tính năng', shadow ? 'tuần 7+' : 'chưa giao', 'tuần 2'],
            ['PR lớn nhất', '3.012 dòng', '180 dòng'],
          ],
          hl: [0, 1, 2],
          tone: 'kernel',
        };
      },
    );
  }

  r.step(
    {
      title: 'Module lớn hơn: strangler fig',
      note: (
        <>
          <p>
            Nếu cần thay cả module billing (20.000 dòng) chứ không chỉ một hàm, đừng viết lại một lần. Dựng một lớp định tuyến phía trước,
            chuyển từng luồng sang code mới (tính hoá đơn, rồi hoàn tiền, rồi báo cáo), mỗi luồng có shadow và flag riêng. Code cũ co dần lại
            như cây bị cây đa bóp nghẹt.
          </p>
          <p>
            Cùng nguyên tắc với hàm nhỏ: luôn có một bản chạy được, luôn lùi được. Xem thêm bài{' '}
            <a href="#/lesson/monolith-microservices">Monolith và microservices</a>, <a href="#/lesson/live-data-migration">Di chuyển dữ liệu
            đang chạy</a>.
          </p>
        </>
      ),
    },
    (s) => {
      s.hl = [];
      s.itemsHl = [];
      s.tbl = {
        title: 'Strangler fig cho module billing',
        head: ['luồng', 'đang chạy', 'trạng thái'],
        rows: [
          ['tính hoá đơn', 'code mới', 'xong, shadow 7 ngày'],
          ['hoàn tiền', 'code cũ + shadow', 'đang so'],
          ['báo cáo thuế', 'code cũ', 'chưa bắt đầu'],
        ],
        hl: [0],
        tone: 'dns',
      };
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Trình tự an toàn: <b>chụp hành vi</b> (golden master trên dữ liệu thật đã ẩn danh) → <b>seam</b> cho đồng hồ, DB, HTTP → <b>bước
            nhỏ</b> có test xanh và commit sau mỗi bước → tính năng là commit riêng → <b>shadow</b> trên production → chuyển dần qua flag → xoá
            code cũ.
          </p>
          <p>
            Ba lỗi hay gặp: viết lại từ đầu, &quot;sửa luôn&quot; bug trong lúc refactor, PR hàng nghìn dòng. Thử đổi Inputs: viết lại hay
            refactor, có hay không so sánh song song.
          </p>
        </>
      ),
    },
    (s) => {
      s.status =
        approach === 'refactor'
          ? shadow
            ? 'Tính năng lên đúng hạn, 0 hoá đơn sai'
            : 'Tính năng lên đúng hạn, 480 hoá đơn phải điều chỉnh'
          : shadow
            ? 'Không sự cố nhưng trễ 5+ tuần'
            : 'Sự cố, rollback, tính năng chưa ship';
      s.tone = approach === 'refactor' && shadow ? 'ok' : approach === 'refactor' || shadow ? 'kernel' : 'danger';
    },
  );

  return r.frames;
}

/* ---------------- Hình ---------------- */

function LinesPanel({ x, y, w, h, p }: { x: number; y: number; w: number; h: number; p: Panel }) {
  const bg = (k?: JLine['k']) =>
    k === 'add'
      ? 'color-mix(in srgb, var(--c-ok) 22%, transparent)'
      : k === 'del'
        ? 'color-mix(in srgb, var(--c-danger) 20%, transparent)'
        : k === 'hl'
          ? 'color-mix(in srgb, var(--c-kernel) 18%, transparent)'
          : undefined;
  return (
    <Html x={x} y={y} w={w} h={h}>
      <div className={`minitable tone-${p.tone}`}>
        <div className="minitable-title">{p.title}</div>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.45, padding: '4px 6px', whiteSpace: 'pre-wrap' }}>
          {p.lines.map((l, i) => (
            <div key={i} style={{ background: bg(l.k), minHeight: '1.45em' }}>
              {l.t}
            </div>
          ))}
        </div>
      </div>
    </Html>
  );
}

const STRIP_TONE: Record<StripSt, Tone> = { raw: 'muted', seam: 'ok', moved: 'muted', bad: 'danger' };

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  return (
    <Stage label="Refactor hàm legacy: golden master, seam, bước nhỏ, shadow">
      {/* Hàm cũ */}
      <Box x={20} y={20} w={300} h={298} title="calculateInvoice()" sub={s.fnSub} tone="app">
        {STRIPS.map((st, i) => {
          const state = s.strips[st.k];
          const y = 52 + i * 30;
          const hl = s.hl.includes(st.k);
          const tone: Tone = state === 'raw' ? st.tone : STRIP_TONE[state];
          const txt = state === 'seam' ? st.seam! : state === 'moved' ? `→ ${st.moved}` : st.raw;
          const right = state === 'seam' ? 'seam' : state === 'moved' ? '1 dòng' : state === 'bad' ? '✕ đỏ' : st.n;
          return (
            <g key={st.k} className={`tone-${tone}`}>
              <rect
                x={10}
                y={y}
                width={280}
                height={26}
                rx={6}
                style={{
                  fill: state === 'moved' ? 'transparent' : 'var(--tone-bg)',
                  stroke: 'var(--tone)',
                  strokeWidth: hl ? 2.6 : 1.2,
                  strokeDasharray: state === 'moved' || state === 'seam' ? '5 3' : undefined,
                }}
              />
              <text x={20} y={y + 18} fontSize={state === 'raw' || state === 'bad' ? 13.5 : 12} className={state === 'raw' || state === 'bad' ? undefined : 'mono'}>
                {txt}
              </text>
              <text x={282} y={y + 18} fontSize={11} textAnchor="end" className="mono" style={{ fill: 'var(--muted)' }}>
                {right}
              </text>
            </g>
          );
        })}
      </Box>

      {/* Code mới */}
      <Box x={340} y={20} w={310} h={298} title={s.midTitle} sub={s.midSub} tone="dns" dim={!s.items.length}>
        {s.items.map((it, i) => {
          const y = 52 + i * 30;
          const hl = s.itemsHl.includes(i);
          return (
            <g key={it.name} className={`tone-${it.tone}`}>
              <rect x={10} y={y} width={290} height={26} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: hl ? 2.6 : 1.2 }} />
              <text x={20} y={y + 18} fontSize={12} className="mono">
                {it.name}
              </text>
              <text x={292} y={y + 18} fontSize={12.5} textAnchor="end" style={{ fill: 'var(--muted)' }}>
                {it.sub}
              </text>
            </g>
          );
        })}
      </Box>

      {/* Lưới an toàn */}
      <Box x={670} y={20} w={270} h={298} title="Lưới an toàn" sub="test · commit · shadow" tone="ok">
        {s.safety.map((kv, i) => (
          <g key={kv.k}>
            <text x={12} y={72 + i * 28} fontSize={14}>
              {kv.k}
            </text>
            <text
              x={258}
              y={72 + i * 28}
              fontSize={12.5}
              fontWeight={700}
              textAnchor="end"
              className={['mono', kv.tone && `tone-${kv.tone} tone-text`].filter(Boolean).join(' ')}
            >
              {kv.v}
            </text>
          </g>
        ))}
      </Box>

      <LinesPanel x={20} y={328} w={450} h={138} p={s.left} />
      <Html x={486} y={328} w={454} h={138}>
        <MiniTable title={s.tbl.title} head={s.tbl.head} rows={s.tbl.rows} highlight={s.tbl.hl} tone={s.tbl.tone} />
      </Html>

      <Box x={20} y={472} w={920} h={48} title={s.status} tone={s.tone} active={s.tone === 'danger'} />
      <Label x={928} y={502} anchor="end" size={13} tone="muted">
        {s.clock}
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần</h2>
      <p>
        Mỗi hệ thống sống đủ lâu đều có một hàm như <code>calculateInvoice</code>: dài, không test, ai sửa cũng sợ. Nó thường nằm đúng ở chỗ
        quan trọng nhất (tính tiền, phân quyền, định tuyến đơn), nên càng sợ càng không ai dọn, và mỗi tính năng mới lại thêm một nhánh if.
        Refactor an toàn là kỹ năng giúp bạn thay đổi những chỗ đó mà không trả giá bằng sự cố.
      </p>
      <p>
        Định nghĩa thực dụng của Michael Feathers: legacy code là code <b>không có test</b>. Không có test thì không có cách nào biết một thay
        đổi có giữ nguyên hành vi hay không, nên mọi thay đổi đều là đoán.
      </p>

      <h2>Cách làm từng bước</h2>
      <ol>
        <li>
          <b>Characterization / golden master test</b>: chạy hàm cũ trên một mẫu dữ liệu thật (đã ẩn danh), lưu toàn bộ output, kể cả lỗi và
          hành vi lạ. Test so output mới với output đã lưu. Thư viện: ApprovalTests (Java, C#, Node…), Verify (.NET), insta (Rust),{' '}
          <code>toMatchFileSnapshot</code> (Vitest), golden file với cờ <code>-update</code> (Go).
        </li>
        <li>
          <b>Seam</b>: chỗ đổi được hành vi mà không sửa code ở đó. Đồng hồ, DB, HTTP, random, biến môi trường thành tham số hoặc interface.
          Seam đầu tiên tạo ra <i>trước</i> khi có test, nên phải nhỏ và máy móc (dùng refactor tự động của IDE).
        </li>
        <li>
          <b>Kiểm lưới</b>: cố ý phá một điều kiện xem golden có đỏ không (mutation thủ công), đo coverage, thêm ca cho nhánh chưa phủ.
        </li>
        <li>
          <b>Bước nhỏ</b>: Extract Function, Replace Nested Conditional with Table/Strategy, Move Side Effects to Caller. Chạy test sau mỗi
          bước, commit khi xanh, revert khi đỏ.
        </li>
        <li>
          <b>Tính năng</b> là commit riêng, sau khi cấu trúc đã sẵn sàng. &quot;Make the change easy, then make the easy change&quot;.
        </li>
        <li>
          <b>Shadow / dark launch</b>: chạy cũ và mới song song trên production, trả kết quả cũ, log khác biệt. Chỉ chuyển khi khác biệt bằng 0
          trong đủ lâu. Phần mới phải không có side effect.
        </li>
        <li>
          <b>Chuyển dần</b> qua feature flag, giữ code cũ một thời gian để lùi, rồi xoá trong commit riêng.
        </li>
      </ol>

      <h2>Viết lại hay refactor</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Viết lại từ đầu</th>
            <th>Refactor có test</th>
            <th>Strangler fig</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đơn vị thay</td>
            <td>Cả hệ thống, một lần</td>
            <td>Từng bước nhỏ trong cùng code</td>
            <td>Từng luồng, sau lớp định tuyến</td>
          </tr>
          <tr>
            <td>Hành vi lạ của bản cũ</td>
            <td>Phải tự khám phá lại, thường trên production</td>
            <td>Golden master giữ hộ</td>
            <td>Shadow từng luồng</td>
          </tr>
          <tr>
            <td>Giao giá trị</td>
            <td>Chỉ khi xong hết</td>
            <td>Sau mỗi vài commit</td>
            <td>Sau mỗi luồng</td>
          </tr>
          <tr>
            <td>Dừng giữa chừng</td>
            <td>Mất gần hết công</td>
            <td>Phần đã làm vẫn có ích</td>
            <td>Hệ thống lai vẫn chạy</td>
          </tr>
          <tr>
            <td>Hợp khi</td>
            <td>Rất nhỏ, hoặc đổi hẳn nền tảng mà code cũ không chạy được nữa</td>
            <td>Hàm/class lớn trong một service</td>
            <td>Module lớn, tách service</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Big rewrite</b>: tin rằng spec là hệ thống. Hành vi thật gồm cả bug mà khách hàng đã quen và luật không ai còn nhớ.
        </li>
        <li>
          <b>&quot;Sửa luôn&quot; bug trong lúc refactor</b>: trộn đổi hành vi vào đổi cấu trúc, golden đỏ mà không biết vì sao. Ghi ticket,
          sửa ở commit riêng sau khi refactor xong và cập nhật golden có chủ đích.
        </li>
        <li>
          <b>PR 3.000 dòng</b>: không ai review nổi. Giữ PR dưới ~200–400 dòng, tách refactor khỏi feat.
        </li>
        <li>
          <b>Golden master không tất định</b>: quên seam cho đồng hồ, random, thứ tự map, nên test đỏ ngẫu nhiên và bị tắt. Luôn chạy hai lần
          liên tiếp để kiểm.
        </li>
        <li>
          <b>Mẫu dữ liệu nghèo</b>: chỉ lấy 100 đơn gần nhất. Chọn mẫu có chủ đích theo nhánh (loại khách, tiền tệ, hoàn trả, lỗi) và đo
          coverage.
        </li>
        <li>
          <b>Đưa dữ liệu thật chưa ẩn danh vào repo</b>: tên, email, mã số thuế của khách nằm trong git mãi mãi.
        </li>
        <li>
          <b>Shadow có side effect</b>: bản mới cũng ghi DB, gửi email, gọi cổng thanh toán, nên khách nhận hai email hoặc bị trừ tiền hai
          lần.
        </li>
      </ul>

      <h2>Tự làm thử</h2>
      <pre>
        <code>{`# Ai đã sửa file này, sửa bao nhiêu lần (điểm nóng)
git log --format=%an -- billing/invoice.go | sort | uniq -c | sort -rn
git log --oneline -- billing/invoice.go | wc -l

# Golden master trong Go: ghi lần đầu, sau đó so sánh
go test ./billing -run Golden -update
go test ./billing -run Golden -count=2      # chạy 2 lần: phải giống nhau

# Coverage của golden: nhánh nào chưa phủ
go test ./billing -run Golden -coverprofile=c.out && go tool cover -html=c.out

# Mutation testing tự động (thay cho phá tay)
npx stryker run          # Node
mvn org.pitest:pitest-maven:mutationCoverage   # Java`}</code>
      </pre>
      <p>
        Unit test cho các hàm đã tách xem bài <a href="#/lesson/unit-testing">Unit test</a>; kiểm phần còn chạm DB thật ở bài{' '}
        <a href="#/lesson/integration-testing">Integration test</a>; chuyển dần bằng flag ở bài <a href="#/lesson/feature-flags">Feature flag</a>{' '}
        và pipeline ở bài <a href="#/lesson/cicd-deploy">CI/CD & chiến lược deploy</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'refactoring-legacy',
  section: 'eng',
  order: 859,
  level: 'Middle',
  title: 'Refactor code cũ an toàn',
  short: 'Characterization test, bước nhỏ',
  summary:
    'Sửa một hàm 800 dòng không ai dám đụng: viết test chụp hành vi hiện tại, tách từng bước nhỏ, seam để thay phụ thuộc, và strangler cho module lớn.',
  code: [
    { name: 'golden', lang: 'go', source: '', variants: GOLDEN, caption: 'Characterization test: chụp output của hàm cũ' },
    { name: 'invoice', lang: 'go', source: '', variants: INVOICE, caption: 'Sau refactor: seam, bảng luật, tính năng mới, shadow' },
    { name: 'git-log.txt', lang: 'text', source: GITLOG, caption: 'Lịch sử commit nhỏ của nhánh refactor' },
  ],
  inputs: [
    {
      key: 'approach',
      label: 'Cách làm',
      type: 'select',
      options: [
        { value: 'refactor', label: 'Refactor có test (golden master)' },
        { value: 'rewrite', label: 'Viết lại từ đầu' },
      ],
    },
    { key: 'shadow', label: 'So sánh song song trên production', type: 'toggle', hint: 'Chạy cũ và mới cùng lúc, trả kết quả cũ, log khác biệt' },
  ],
  defaults: { approach: 'refactor', shadow: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Logic tính toán' },
    { tone: 'hw', label: 'DB, side effect' },
    { tone: 'net', label: 'Gọi HTTP' },
    { tone: 'kernel', label: 'Đồng hồ, đang chạy' },
    { tone: 'dns', label: 'Code mới tách ra' },
    { tone: 'ok', label: 'Seam, test xanh' },
    { tone: 'danger', label: 'Lỗi, rủi ro' },
  ],
};

export default lesson;
