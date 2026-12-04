import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Change = 'add' | 'rename' | 'type';
type CI = 'idle' | 'run' | 'ok' | 'fail' | 'none';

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

interface Consumer {
  txt: string;
  tone: Tone;
}

interface S {
  ci: { unit: CI; integ: CI; verify: CI; cani: CI };
  deploy: string;
  deployTone: Tone;
  pr: string;
  mob: Consumer;
  bil: Consumer;
  broker: string[][];
  brokerHl: number[];
  wires: { mob: boolean; bil: boolean; ver: boolean; traffic: boolean };
  pkt: { k: string; text: string; tone: Tone; x: number; y: number; on: boolean };
  left: Panel;
  tbl: Tbl;
  status: string;
  tone: Tone;
  clock: string;
}

const CHANGE_NAME: Record<Change, string> = {
  add: 'thêm field currency',
  rename: 'đổi tên customer_id → customerId',
  type: 'đổi kiểu total: số → object',
};

/* JSON response GET /orders/42 */
const OLD: JLine[] = [
  { t: '{' },
  { t: '  "id": 42,' },
  { t: '  "status": "PAID",' },
  { t: '  "customer_id": "c-9",' },
  { t: '  "total": 249000,' },
  { t: '  "created_at": "2026-11-28T09:12:00Z"' },
  { t: '}' },
];

function diffLines(ch: Change): JLine[] {
  const L = OLD.map((l) => ({ ...l }));
  if (ch === 'add') L.splice(5, 0, { t: '  "currency": "VND",', k: 'add' });
  if (ch === 'rename') L.splice(3, 1, { t: '  "customer_id": "c-9",', k: 'del' }, { t: '  "customerId": "c-9",', k: 'add' });
  if (ch === 'type')
    L.splice(4, 1, { t: '  "total": 249000,', k: 'del' }, { t: '  "total": { "amount": 249000, "currency": "VND" },', k: 'add' });
  return L;
}

function expandLines(ch: Change): JLine[] {
  const L = OLD.map((l) => ({ ...l }));
  if (ch === 'rename') L.splice(4, 0, { t: '  "customerId": "c-9",', k: 'add' });
  else L.splice(5, 0, { t: '  "total_money": { "amount": 249000, "currency": "VND" },', k: 'add' });
  return L;
}

function contractLines(ch: Change): JLine[] {
  const L: JLine[] = OLD.map((l) => ({ ...l }));
  if (ch === 'rename') L.splice(3, 1, { t: '  "customer_id": "c-9",', k: 'del' }, { t: '  "customerId": "c-9",', k: 'hl' });
  else L.splice(4, 1, { t: '  "total": 249000,', k: 'del' }, { t: '  "total_money": { "amount": 249000, "currency": "VND" },', k: 'hl' });
  return L;
}

const PACT: JLine[] = [
  { t: '{ "consumer": "billing-service",' },
  { t: '  "provider": "order-service",' },
  { t: '  "state": "order 42 exists",', k: 'hl' },
  { t: '  "request": { "method": "GET", "path": "/orders/42" },' },
  { t: '  "response": { "status": 200, "body": {' },
  { t: '    "id": 42, "total": 249000, "customer_id": "c-9" } },', k: 'hl' },
  { t: '  "matchingRules": { "$.total": "type",' },
  { t: '    "$.id": "type", "$.customer_id": "type" } }' },
];

const SEL = 'mainBranch + deployedOrReleased';

/* ---------------- Code ---------------- */

const PACT_TEST: CodeFile['variants'] = {
  go: {
    file: 'order_client_pact_test.go',
    source: `// billing-service: consumer test với pact-go v2
func TestOrderClient_GetOrder(t *testing.T) {
	mock, _ := consumer.NewV4Pact(consumer.MockHTTPProviderConfig{ «mock»
		Consumer: "billing-service", Provider: "order-service", «mock»
	})
	err := mock.AddInteraction().
		Given("order 42 exists"). «state»
		UponReceiving("get order 42 for invoicing"). «interaction»
		WithRequest("GET", "/orders/42"). «interaction»
		WillRespondWith(200, func(b *consumer.V4ResponseBuilder) {
			b.JSONBody(matchers.Map{ // chỉ field billing thật sự đọc «matcher»
				"id":          matchers.Like(42), «matcher»
				"total":       matchers.Like(249000), «matcher»
				"customer_id": matchers.Like("c-9"), «matcher»
			})
		}).
		ExecuteTest(t, func(cfg consumer.MockServerConfig) error { «call»
			c := NewOrderClient(fmt.Sprintf("http://%s:%d", cfg.Host, cfg.Port)) «call»
			o, err := c.GetOrder(context.Background(), 42) «call»
			if err != nil {
				return err
			}
			assert.Equal(t, int64(249000), o.Total) «assert»
			return nil
		}) // pass → ghi pacts/billing-service-order-service.json «write»
	assert.NoError(t, err)
}`,
  },
  node: {
    file: 'orderClient.pact.test.ts',
    source: `// billing-service: consumer test với @pact-foundation/pact
import { PactV3, MatchersV3 } from '@pact-foundation/pact';
const { like } = MatchersV3;

const provider = new PactV3({ consumer: 'billing-service', provider: 'order-service' }); «mock»

it('lấy đơn 42 để lập hoá đơn', () => {
  provider
    .given('order 42 exists') «state»
    .uponReceiving('get order 42 for invoicing') «interaction»
    .withRequest({ method: 'GET', path: '/orders/42' }) «interaction»
    .willRespondWith({
      status: 200,
      // chỉ field billing thật sự đọc «matcher»
      body: { id: like(42), total: like(249000), customer_id: like('c-9') }, «matcher»
    });

  return provider.executeTest(async (mock) => { «call»
    const order = await new OrderClient(mock.url).getOrder(42); «call»
    expect(order.total).toBe(249000); «assert»
  }); // pass → ghi pacts/billing-service-order-service.json «write»
});`,
  },
  java: {
    file: 'OrderClientPactTest.java',
    source: `// billing-service: consumer test với pact-jvm (JUnit 5)
@ExtendWith(PactConsumerTestExt.class)
@PactTestFor(providerName = "order-service") «mock»
class OrderClientPactTest {

  @Pact(consumer = "billing-service") «mock»
  V4Pact getOrder(PactDslWithProvider builder) {
    return builder
        .given("order 42 exists") «state»
        .uponReceiving("get order 42 for invoicing") «interaction»
        .path("/orders/42").method("GET") «interaction»
        .willRespondWith().status(200)
        .body(new PactDslJsonBody() // chỉ field billing thật sự đọc «matcher»
            .integerType("id", 42) «matcher»
            .integerType("total", 249000) «matcher»
            .stringType("customer_id", "c-9")) «matcher»
        .toPact(V4Pact.class);
  }

  @Test
  void readsTotal(MockServer mock) { «call»
    Order o = new OrderClient(mock.getUrl()).getOrder(42); «call»
    assertEquals(249000L, o.total()); «assert»
  } // pass → target/pacts/billing-service-order-service.json «write»
}`,
  },
  csharp: {
    file: 'OrderClientPactTests.cs',
    source: `// billing-service: consumer test với PactNet 4
public class OrderClientPactTests
{
    private readonly IPactBuilderV4 pact = Pact.V4("billing-service", "order-service", new PactConfig()) «mock»
        .WithHttpInteractions(); «mock»

    [Fact]
    public async Task GetOrder_ReadsTotal()
    {
        pact.UponReceiving("get order 42 for invoicing") «interaction»
            .Given("order 42 exists") «state»
            .WithRequest(HttpMethod.Get, "/orders/42") «interaction»
            .WillRespond().WithStatus(HttpStatusCode.OK)
            .WithJsonBody(new // chỉ field billing thật sự đọc «matcher»
            {
                id = Match.Type(42), «matcher»
                total = Match.Type(249000), «matcher»
                customer_id = Match.Type("c-9"), «matcher»
            });

        await pact.VerifyAsync(async ctx => «call»
        {
            var order = await new OrderClient(ctx.MockServerUri).GetOrderAsync(42); «call»
            Assert.Equal(249000, order.Total); «assert»
        }); // pass → pacts/billing-service-order-service.json «write»
    }
}`,
  },
  rust: {
    file: 'order_client_pact.rs',
    source: `// billing-service: consumer test với pact_consumer
#[tokio::test]
async fn get_order_reads_total() {
    let pact = PactBuilder::new_v4("billing-service", "order-service") «mock»
        .interaction("get order 42 for invoicing", "", |mut i| { «interaction»
            i.given("order 42 exists"); «state»
            i.request.get().path("/orders/42"); «interaction»
            // chỉ field billing thật sự đọc «matcher»
            i.response.ok().json_body(json_pattern!({ «matcher»
                "id": like!(42), «matcher»
                "total": like!(249000), «matcher»
                "customer_id": like!("c-9"), «matcher»
            }));
            i
        })
        .start_mock_server(None, None); «call»

    let client = OrderClient::new(pact.url().as_str()); «call»
    let order = client.get_order(42).await.unwrap(); «call»
    assert_eq!(order.total, 249000); «assert»
} // drop mock server → ghi target/pacts/billing-service-order-service.json «write»`,
  },
};

const HANDLER: CodeFile['variants'] = {
  go: {
    file: 'order_handler.go',
    source: `// order-service: DTO trong giai đoạn chuyển tiếp (expand)
type Money struct {
	Amount   int64  \`json:"amount"\`
	Currency string \`json:"currency"\`
}

type OrderDTO struct { «dto»
	ID            int64  \`json:"id"\`
	Status        string \`json:"status"\`
	CustomerID    string \`json:"customer_id"\`        // cũ: consumer cũ còn đọc «old»
	CustomerIDNew string \`json:"customerId"\`         // mới, song song «expand»
	Total         int64  \`json:"total"\`              // cũ: mobile 4.7 còn đọc «old»
	TotalMoney    Money  \`json:"total_money"\`        // mới, song song «expand»
	Currency      string \`json:"currency,omitempty"\` // thêm field: an toàn «add»
}

func (h *Handler) GetOrder(w http.ResponseWriter, r *http.Request) { «handler»
	o, err := h.repo.Find(r.Context(), r.PathValue("id"))
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	dto := OrderDTO{ID: o.ID, Status: o.Status, «handler»
		CustomerID: o.CustomerID, CustomerIDNew: o.CustomerID, «old,expand»
		Total: o.TotalMinor, TotalMoney: Money{o.TotalMinor, o.Currency}, «old,expand»
		Currency: o.Currency} «add»
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(dto) «encode»
}`,
  },
  node: {
    file: 'orders.route.ts',
    source: `// order-service: DTO trong giai đoạn chuyển tiếp (expand)
interface OrderDto { «dto»
  id: number;
  status: string;
  customer_id: string;  // cũ: consumer cũ còn đọc «old»
  customerId: string;   // mới, song song «expand»
  total: number;        // cũ: mobile 4.7 còn đọc «old»
  total_money: { amount: number; currency: string }; // mới, song song «expand»
  currency?: string;    // thêm field: an toàn «add»
}

app.get('/orders/:id', async (req, res) => { «handler»
  const o = await repo.find(req.params.id);
  if (!o) return res.status(404).json({ error: 'not found' });
  const dto: OrderDto = { id: o.id, status: o.status, «handler»
    customer_id: o.customerId, customerId: o.customerId, «old,expand»
    total: o.totalMinor, total_money: { amount: o.totalMinor, currency: o.currency }, «old,expand»
    currency: o.currency }; «add»
  res.json(dto); «encode»
});`,
  },
  java: {
    file: 'OrderController.java',
    source: `// order-service: DTO trong giai đoạn chuyển tiếp (expand)
public record Money(long amount, String currency) {}

public record OrderDto( «dto»
    long id,
    String status,
    @JsonProperty("customer_id") String customerIdOld, // cũ «old»
    String customerId,                                  // mới, song song «expand»
    long total,                                         // cũ: mobile 4.7 còn đọc «old»
    @JsonProperty("total_money") Money totalMoney,      // mới, song song «expand»
    String currency) {}                                 // thêm field: an toàn «add»

@GetMapping("/orders/{id}") «handler»
public ResponseEntity<OrderDto> get(@PathVariable long id) {
  return repo.findById(id)
      .map(o -> new OrderDto(o.getId(), o.getStatus(), «handler»
          o.getCustomerId(), o.getCustomerId(), «old,expand»
          o.getTotalMinor(), new Money(o.getTotalMinor(), o.getCurrency()), «old,expand»
          o.getCurrency())) «add»
      .map(ResponseEntity::ok) «encode»
      .orElse(ResponseEntity.notFound().build());
}`,
  },
  csharp: {
    file: 'OrderEndpoints.cs',
    source: `// order-service: DTO trong giai đoạn chuyển tiếp (expand)
public record Money(long Amount, string Currency);

public record OrderDto( «dto»
    long Id,
    string Status,
    [property: JsonPropertyName("customer_id")] string CustomerIdOld, // cũ «old»
    string CustomerId,                                                // mới «expand»
    long Total,                                                       // cũ: mobile 4.7 «old»
    [property: JsonPropertyName("total_money")] Money TotalMoney,     // mới «expand»
    string? Currency);                                                // thêm field «add»

app.MapGet("/orders/{id:long}", async (long id, OrderRepo repo) => «handler»
{
    var o = await repo.FindAsync(id);
    if (o is null) return Results.NotFound();
    return Results.Ok(new OrderDto(o.Id, o.Status, «handler»
        o.CustomerId, o.CustomerId, «old,expand»
        o.TotalMinor, new Money(o.TotalMinor, o.Currency), «old,expand»
        o.Currency)); «add,encode»
});`,
  },
  rust: {
    file: 'orders.rs',
    source: `// order-service: DTO trong giai đoạn chuyển tiếp (expand)
#[derive(Serialize)]
struct Money { amount: i64, currency: String }

#[derive(Serialize)]
struct OrderDto { «dto»
    id: i64,
    status: String,
    customer_id: String,          // cũ: consumer cũ còn đọc «old»
    #[serde(rename = "customerId")]
    customer_id_new: String,      // mới, song song «expand»
    total: i64,                   // cũ: mobile 4.7 còn đọc «old»
    total_money: Money,           // mới, song song «expand»
    #[serde(skip_serializing_if = "Option::is_none")]
    currency: Option<String>,     // thêm field: an toàn «add»
}

async fn get_order(State(db): State<PgPool>, Path(id): Path<i64>) -> Result<Json<OrderDto>, StatusCode> { «handler»
    let o = repo::find(&db, id).await.map_err(|_| StatusCode::NOT_FOUND)?;
    Ok(Json(OrderDto { id: o.id, status: o.status, «handler»
        customer_id: o.customer_id.clone(), customer_id_new: o.customer_id, «old,expand»
        total: o.total_minor, total_money: Money { amount: o.total_minor, currency: o.currency.clone() }, «old,expand»
        currency: Some(o.currency) })) «add,encode»
}`,
  },
};

const CI_YML = `# billing-service (consumer): .github/workflows/ci.yml
- run: go test ./...                 # chạy pact test, sinh pacts/*.json
- run: pact-broker publish ./pacts --branch main --consumer-app-version $GIT_SHA
- run: ./deploy.sh production
- run: pact-broker record-deployment --pacticipant billing-service --version $GIT_SHA --environment production

# order-service (provider): .github/workflows/ci.yml
jobs:
  test:
    steps:
      - run: go test ./...                     # unit: 312 test
      - run: go test -tags=integration ./...   # Testcontainers Postgres
      - run: go test -tags=pact ./pact/...     # verify pact của consumer
        env:
          PACT_BROKER_BASE_URL: https://pact.internal
          PACT_PROVIDER_VERSION: \${{ github.sha }}
          PACT_PROVIDER_BRANCH: \${{ github.head_ref }}
          PACT_PUBLISH_RESULTS: "true"
          # selectors: { mainBranch: true } + { deployedOrReleased: true }
      - run: pact-broker can-i-deploy --pacticipant order-service --version \${{ github.sha }} --to-environment production
  deploy:
    needs: test
    steps:
      - run: ./deploy.sh production
      - run: pact-broker record-deployment --pacticipant order-service --version \${{ github.sha }} --environment production
`;

const ciLine = (needle: string) => CI_YML.split('\n').findIndex((l) => l.includes(needle)) + 1;
const CI = {
  cTest: ciLine('chạy pact test'),
  publish: ciLine('pact-broker publish'),
  cRecord: ciLine('pacticipant billing-service'),
  unit: ciLine('unit: 312'),
  integ: ciLine('Testcontainers'),
  verify: ciLine('verify pact của'),
  sel: ciLine('selectors:'),
  cani: ciLine('can-i-deploy'),
  pRecord: ciLine('record-deployment --pacticipant order-service'),
};
const ci = (...ls: number[]) => `ci.yml:${ls.join(',')}`;

/* ---------------- Kịch bản ---------------- */

const LANE_Y = 250;

function build(inputs: InputValues) {
  const ch: Change = (['add', 'rename', 'type'] as const).includes(inputs.change as Change) ? (inputs.change as Change) : 'type';
  const contract = inputs.contract === undefined ? true : Boolean(inputs.contract);
  const breaking = ch !== 'add';
  const mobBreaks = ch === 'type';

  const r = recorder<S>({
    ci: { unit: 'idle', integ: 'idle', verify: contract ? 'idle' : 'none', cani: contract ? 'idle' : 'none' },
    deploy: 'prod: v3.12',
    deployTone: 'app',
    pr: 'production ổn định',
    mob: { txt: '✓ hiện 249.000 ₫', tone: 'app' },
    bil: { txt: '✓ lập hoá đơn', tone: 'app' },
    broker: [],
    brokerHl: [],
    wires: { mob: false, bil: false, ver: false, traffic: true },
    pkt: { k: 'req', text: 'GET /orders/42', tone: 'app', x: 690, y: LANE_Y, on: false },
    left: { title: 'GET /orders/42 · v3.12 (production)', tone: 'app', lines: OLD },
    tbl: {
      title: 'order-service v3.12',
      head: ['chỉ số', 'giá trị'],
      rows: [
        ['GET /orders/{id}', '1.800 req/phút'],
        ['consumer đã biết', 'mobile-app, billing'],
        ['unit / integration', '312 / 41 test'],
        ['tài liệu OpenAPI', 'viết tay, sửa 2023'],
      ],
      hl: [],
      tone: 'muted',
    },
    status: 'order-service v3.12 phục vụ hai consumer',
    tone: 'app',
    clock: 'Thứ 2 09:00',
  });
  const s = r.state;
  const pkt = (k: string, text: string, tone: Tone, x: number, y: number) => {
    s.pkt = { k, text, tone, x, y, on: true };
  };
  const hide = () => {
    s.pkt = { ...s.pkt, on: false };
  };

  /* ===== Phần chung ===== */
  r.step({
    title: 'order-service và hai consumer',
    note: (
      <>
        <p>
          <b>order-service</b> (provider) trả chi tiết đơn hàng qua <code>GET /orders/{'{id}'}</code>, khoảng 1.800 request mỗi phút. Hai
          service khác gọi nó: <b>mobile-app</b> (màn chi tiết đơn, 1,2 triệu người dùng) và <b>billing-service</b> (lập hoá đơn điện tử,
          ~50 hoá đơn mỗi phút).
        </p>
        <p>
          Mỗi đội có repo, CI và lịch deploy riêng. Điểm nối duy nhất giữa họ là JSON bên trái. Câu hỏi của bài: khi đội order sửa JSON
          này, làm sao biết trước là có làm vỡ ai không?
        </p>
      </>
    ),
    code: 'handler:@dto',
    log: log.app('order-service v3.12 · GET /orders/{id} p99 38ms · 1.8k rpm'),
  });

  r.step(
    {
      title: 'Ai đang đọc field nào? Đội order không biết',
      note: (
        <>
          <p>
            Bảng bên phải là sự thật: mobile đọc <code>status</code> và <code>total</code>, billing đọc <code>total</code> và{' '}
            <code>customer_id</code>, còn <code>created_at</code> không ai dùng. Nhưng thông tin này nằm rải rác trong code của đội khác,
            không nằm ở đâu mà đội order nhìn được.
          </p>
          <p>
            Tài liệu OpenAPI thì có, nhưng nó mô tả cái provider <i>trả</i>, không phải cái consumer <i>cần</i>. Nó cũng viết tay từ 2023, đã
            lệch với code.
          </p>
        </>
      ),
      code: 'pact-test:@matcher',
    },
    (s) => {
      s.tbl = {
        title: 'Consumer thật sự đọc gì (nằm trong code của họ)',
        head: ['consumer', 'field', 'dùng để'],
        rows: [
          ['mobile-app', 'status', 'nhãn "Đã thanh toán"'],
          ['mobile-app', 'total', 'hiện "249.000 ₫"'],
          ['billing', 'total', 'số tiền trên hoá đơn'],
          ['billing', 'customer_id', 'gửi hoá đơn cho ai'],
          ['(không ai)', 'created_at', '-'],
        ],
        hl: [],
        tone: 'dns',
      };
    },
  );

  r.step(
    {
      title: `PR #482: ${CHANGE_NAME[ch]}`,
      note: (
        <>
          {ch === 'type' && (
            <p>
              Công ty mở thị trường Thái Lan, đơn có thể tính bằng THB. Dev đổi <code>total</code> từ số sang object{' '}
              <code>{'{amount, currency}'}</code>. Về thiết kế thì hợp lý: tiền phải đi kèm đơn vị. Về hợp đồng thì đây là thay đổi phá vỡ: ai
              đang đọc <code>total</code> như một số sẽ nhận được object.
            </p>
          )}
          {ch === 'rename' && (
            <p>
              Đội order chuẩn hoá API sang camelCase theo guideline mới, đổi <code>customer_id</code> thành <code>customerId</code>. Đổi
              tên với provider chỉ là refactor; với consumer, field cũ <b>biến mất</b> và một field lạ xuất hiện.
            </p>
          )}
          {ch === 'add' && (
            <p>
              Công ty mở thị trường Thái Lan, dev <b>thêm</b> field <code>currency</code> và giữ nguyên <code>total</code> là số. Không xoá,
              không đổi gì cũ: đây là kiểu thay đổi tương thích ngược.
            </p>
          )}
          <p>Diff bên trái chỉ 1–2 dòng, reviewer duyệt trong 5 phút. Câu hỏi là các lớp test hiện có bắt được gì.</p>
        </>
      ),
      code: ch === 'add' ? 'handler:@add' : 'handler:@dto',
      log: log.app(`PR #482 opened · ${CHANGE_NAME[ch]} · +${ch === 'add' ? 3 : 9} −${ch === 'add' ? 0 : 6}`),
    },
    (s) => {
      s.left = { title: `PR #482 · response sau khi sửa`, tone: breaking ? 'danger' : 'ok', lines: diffLines(ch) };
      s.tbl.hl = ch === 'type' ? [1, 2] : ch === 'rename' ? [3] : [];
      s.pr = 'PR #482 → v3.13';
      s.status = `PR #482: ${CHANGE_NAME[ch]}`;
      s.clock = 'Thứ 2 10:30';
    },
  );

  r.step(
    {
      title: 'Unit test của provider: xanh',
      note: (
        <>
          <p>
            312 unit test chạy trong 40 giây. Vài test cũ assert <code>total == 249000</code> nên đỏ, dev <b>sửa luôn test</b> cho khớp hình
            dạng mới. Đó là việc đúng với unit test: nó kiểm logic của provider theo ý provider.
          </p>
          <p>
            Vấn đề là chính người đổi hợp đồng cũng là người sửa test. Unit test của provider không có cách nào biết consumer mong đợi gì
            (bài <a href="#/lesson/unit-testing">Unit test</a>).
          </p>
        </>
      ),
      code: ci(CI.unit),
      log: log.ok('go test ./... · 312 passed · 40s'),
    },
    (s) => {
      s.ci.unit = 'ok';
      s.tbl.hl = [];
    },
  );

  r.step(
    {
      title: 'Integration test: cũng xanh',
      note: (
        <>
          <p>
            41 integration test dựng Postgres thật bằng Testcontainers, gọi HTTP vào app thật, kiểm query và JSON trả về. Tất cả xanh trong 3
            phút, vì chúng cũng kiểm provider theo kỳ vọng của <b>chính provider</b>.
          </p>
          <p>
            Integration test trả lời &quot;provider có làm đúng điều nó định làm không&quot;, không trả lời &quot;điều nó định làm có còn
            khớp với người dùng nó không&quot; (bài <a href="#/lesson/integration-testing">Integration test</a>).
          </p>
        </>
      ),
      code: ci(CI.integ),
      log: log.ok('integration · 41 passed · postgres:16 container · 3m02s'),
    },
    (s) => {
      s.ci.integ = 'ok';
    },
  );

  r.step(
    {
      title: 'Test của consumer cũng xanh: vì dùng mock tay',
      note: (
        <>
          <p>
            Billing có test cho <code>OrderClient</code>, nhưng server giả trả một file <code>order.json</code> mà ai đó chép từ staging năm
            2023. Mobile cũng vậy. Mock tay này <b>không bao giờ đổi theo provider</b>, nên test consumer xanh mãi, kể cả khi provider thật
            đã khác.
          </p>
          <p>
            Đây là lỗ hổng điển hình: provider test với kỳ vọng của mình, consumer test với bản sao cũ của provider. Hai bên đều xanh, nhưng
            khoảng giữa không ai kiểm.
          </p>
        </>
      ),
      log: log.warn('billing: OrderClientTest uses fixtures/order.json (last modified 2023-04-11)'),
    },
    (s) => {
      s.bil = { txt: '✓ test xanh (mock cũ)', tone: 'muted' };
      s.mob = { txt: '✓ test xanh (mock cũ)', tone: 'muted' };
    },
  );

  r.step(
    {
      title: 'Còn E2E và kiểm schema thì sao?',
      note: (
        <>
          <p>
            Bộ E2E trên staging chạy 40 phút, flaky 8%, chỉ chạy ban đêm nên không chặn PR. Nó phủ luồng đặt hàng chính, không có kịch bản
            lập hoá đơn. Thêm kịch bản cho mọi cặp service thì bộ test càng chậm và càng giòn.
          </p>
          <p>
            Kiểm schema (<code>oasdiff breaking</code> cho OpenAPI, <code>buf breaking</code> cho protobuf) rẻ và nhanh, bắt được đổi kiểu và
            xoá field, nhưng chỉ khi schema sinh từ code. Ở đây OpenAPI viết tay nên diff không thấy gì. Và schema không cho biết field nào
            có người dùng.
          </p>
        </>
      ),
    },
    (s) => {
      s.tbl = {
        title: 'Lớp test nào bắt được thay đổi này?',
        head: ['loại', 'thời gian', 'bắt được?'],
        rows: [
          ['unit (provider)', '40 giây', 'không'],
          ['integration', '3 phút', 'không'],
          ['consumer + mock tay', '10 giây', 'không: mock cũ'],
          ['E2E staging', '40 phút', 'hiếm, flaky 8%'],
          ['contract (Pact)', '~1 phút', 'có, trước merge'],
        ],
        hl: contract ? [4] : [0, 1, 2],
        tone: 'kernel',
      };
      s.status = contract ? 'Đội đã có contract test: xem nó chặn PR thế nào' : 'Chưa có contract test: PR #482 được merge';
      s.tone = contract ? 'kernel' : 'danger';
    },
  );

  if (!contract) {
    /* ===== Không có contract test ===== */
    r.step(
      {
        title: 'Merge và deploy v3.13 lúc 14:00',
        note: (
          <>
            <p>
              CI xanh, rolling deploy 12 pod trong 4 phút. Từ giờ mọi request <code>GET /orders/42</code> nhận JSON mới. Không ai nhắn cho đội
              mobile hay billing, vì không ai biết họ phụ thuộc vào field đó.
            </p>
            <p>
              Lưu ý thời điểm: lỗi hợp đồng không lộ lúc build, lúc test hay lúc deploy. Nó lộ khi <b>request thật đầu tiên</b> chạm tới
              consumer.
            </p>
          </>
        ),
        code: ci(CI.pRecord - 1),
        log: log.app('deploy order-service v3.13 · 12/12 pods ready · 14:04'),
      },
      (s) => {
        s.deploy = 'prod: v3.13 (14:04)';
        s.deployTone = breaking ? 'danger' : 'ok';
        s.clock = 'Thứ 2 14:04';
        s.left = { title: 'GET /orders/42 · v3.13 (production)', tone: breaking ? 'danger' : 'ok', lines: diffLines(ch) };
        pkt('resp', '200 v3.13', breaking ? 'danger' : 'ok', 470, LANE_Y);
        s.status = 'v3.13 đang phục vụ 100% traffic';
        s.tone = breaking ? 'kernel' : 'ok';
      },
    );

    r.step(
      {
        title: mobBreaks ? 'Mobile: crash khi mở chi tiết đơn' : 'Mobile: vẫn ổn',
        note: mobBreaks ? (
          <>
            <p>
              App parse <code>total</code> thành <code>number</code>, nhận object nên ném lỗi; màn chi tiết đơn đóng ngay. Crashlytics báo 18.000
              crash trong 20 phút.
            </p>
            <p>
              Mobile là consumer khó nhất: bản app đã phát hành <b>không sửa được</b> từ phía server. Muốn vá phía app phải chờ store duyệt
              1–3 ngày, và nhiều người dùng không bao giờ cập nhật.
            </p>
          </>
        ) : (
          <>
            <p>
              Mobile không đọc <code>customer_id</code>, và bộ parse JSON của nó bỏ qua field lạ{ch === 'add' ? ' như currency' : ''}. Màn
              chi tiết đơn vẫn hiện <code>249.000 ₫</code>.
            </p>
            <p>Đây là may mắn, không phải thiết kế: không ai kiểm điều này trước khi deploy.</p>
          </>
        ),
        log: mobBreaks
          ? log.warn("mobile 4.7.2: TypeError: total is not a number · 18.042 crashes")
          : log.ok('mobile: order detail render ok · crash-free 99,9%'),
      },
      (s) => {
        pkt('resp', '200 v3.13', mobBreaks ? 'danger' : 'ok', 260, LANE_Y);
        s.mob = mobBreaks ? { txt: '✕ crash khi mở đơn', tone: 'danger' } : { txt: '✓ hiện 249.000 ₫', tone: 'ok' };
        s.clock = 'Thứ 2 14:20';
      },
    );

    r.step(
      {
        title: breaking ? 'Billing: hoá đơn lỗi' : 'Billing: vẫn ổn',
        note:
          ch === 'type' ? (
            <>
              <p>
                Billing (Java, Jackson) map <code>total</code> vào <code>long</code>. Gặp object, Jackson ném{' '}
                <code>MismatchedInputException</code>, job lập hoá đơn thử lại 3 lần rồi đưa vào dead letter. 1.240 hoá đơn kẹt trong 25 phút.
              </p>
              <p>Khách đã trả tiền nhưng chưa có hoá đơn điện tử, kế toán phải đối soát tay.</p>
            </>
          ) : ch === 'rename' ? (
            <>
              <p>
                Tệ hơn crash: billing <b>không lỗi</b>. Field <code>customer_id</code> không còn, Jackson để giá trị <code>null</code>, hoá đơn
                vẫn được tạo nhưng không gắn khách hàng. 1.240 hoá đơn sai được phát hành trong 25 phút.
              </p>
              <p>Lỗi im lặng kiểu này thường chỉ lộ khi khách hàng phàn nàn, hoặc ở kỳ đối soát cuối tháng.</p>
            </>
          ) : (
            <>
              <p>
                Billing đọc <code>total</code> (vẫn là số) và <code>customer_id</code> (vẫn còn). Field <code>currency</code> mới bị bỏ qua vì
                Spring Boot cấu hình Jackson <code>FAIL_ON_UNKNOWN_PROPERTIES = false</code> mặc định.
              </p>
              <p>Thêm field là thay đổi tương thích ngược, với điều kiện consumer là &quot;tolerant reader&quot;.</p>
            </>
          ),
        log:
          ch === 'type'
            ? log.warn('billing: MismatchedInputException: Cannot deserialize long from Object · 1.240 DLQ')
            : ch === 'rename'
              ? log.warn('billing: 1.240 invoices created with customer_id = null')
              : log.ok('billing: invoices 50/min · errors 0'),
      },
      (s) => {
        pkt('resp2', '200 v3.13', breaking ? 'danger' : 'ok', 260, LANE_Y);
        s.bil = ch === 'type' ? { txt: '✕ 1.240 hoá đơn kẹt', tone: 'danger' } : ch === 'rename' ? { txt: '✕ hoá đơn không có khách', tone: 'danger' } : { txt: '✓ lập hoá đơn', tone: 'ok' };
        s.clock = 'Thứ 2 14:29';
        s.status = breaking ? 'Sự cố: consumer vỡ sau khi provider deploy' : 'Không consumer nào vỡ';
        s.tone = breaking ? 'danger' : 'ok';
      },
    );

    r.step(
      {
        title: breaking ? 'Alert sau 25 phút, rollback v3.12' : 'Không có gì vỡ, nhưng đó là may mắn',
        note: breaking ? (
          <>
            <p>
              Alert đến từ phía <b>consumer</b> (crash rate mobile, DLQ của billing), không phải từ order-service: error rate của provider vẫn
              0%, vì nó trả 200 đúng như nó định. On-call của order mất thêm 10 phút để nhận ra lỗi là của mình.
            </p>
            <p>Rollback về v3.12 mất 4 phút. Tổng cộng 33 phút ảnh hưởng.</p>
          </>
        ) : (
          <>
            <p>
              Thay đổi an toàn vì nó chỉ thêm. Nhưng đội order không có cách nào <b>chứng minh</b> điều đó trước khi deploy; nếu có một
              consumer đọc chặt (từ chối field lạ), nó đã vỡ.
            </p>
            <p>Lần tới, ai đó muốn xoá <code>created_at</code> vì &quot;hình như không ai dùng&quot; thì sao?</p>
          </>
        ),
        log: breaking ? log.app('rollback order-service → v3.12 · 14:37') : log.ok('14:30 · all consumers healthy'),
      },
      (s) => {
        hide();
        if (breaking) {
          s.deploy = 'prod: v3.12 (rollback)';
          s.deployTone = 'app';
          s.left = { title: 'GET /orders/42 · v3.12 (đã rollback)', tone: 'app', lines: OLD };
          s.mob = mobBreaks ? { txt: '✓ hết crash', tone: 'ok' } : s.mob;
          s.bil = { txt: '… chạy lại 1.240 hoá đơn', tone: 'kernel' };
          s.clock = 'Thứ 2 14:37';
        }
      },
    );

    r.step(
      {
        title: breaking ? 'Rollback không xoá được hậu quả' : 'Tolerant reader: thêm thì được, đổi thì không',
        note: breaking ? (
          <>
            <p>
              {ch === 'type'
                ? 'Hoá đơn kẹt trong DLQ phải chạy lại tay. Người dùng mobile đã gặp crash, rating app tụt.'
                : '1.240 hoá đơn đã phát hành sai phải huỷ và phát hành lại, kèm thông báo cho khách hàng.'}{' '}
              Rollback chỉ dừng việc gây hại, không đảo ngược dữ liệu đã ghi.
            </p>
            <p>
              Và thay đổi multi-currency vẫn phải làm. Làm lại thế nào để không vỡ? Quy tắc expand → migrate → contract ở bước sau.
            </p>
          </>
        ) : (
          <>
            <p>
              Consumer tốt chỉ đọc field mình cần và bỏ qua phần còn lại (tolerant reader). Khi đó provider được thêm field, thêm endpoint
              thoải mái. Còn xoá, đổi tên, đổi kiểu, đổi nghĩa (đơn vị tiền từ đồng sang xu) luôn là thay đổi phá vỡ.
            </p>
            <p>
              Ngoại lệ hay quên: thêm <b>giá trị enum</b> mới (<code>status: &quot;REFUNDED&quot;</code>) vẫn có thể làm vỡ consumer dùng
              switch không có nhánh mặc định.
            </p>
          </>
        ),
      },
      (s) => {
        s.bil = breaking ? { txt: '✓ đã chạy lại xong', tone: 'ok' } : s.bil;
      },
    );

    r.step(
      {
        title: 'Postmortem: câu hỏi không ai trả lời được',
        note: (
          <>
            <p>
              Câu hỏi quan trọng nhất: &quot;trước khi merge, ai biết field này có người dùng?&quot;. Câu trả lời: không ai. Hành động sửa
              không phải là &quot;review kỹ hơn&quot; mà là đưa kỳ vọng của consumer vào CI của provider.
            </p>
            <p>
              Đó là <b>consumer-driven contract</b>: mỗi consumer tự viết ra đúng những field nó đọc, provider chạy kiểm tra trên các kỳ vọng đó
              trước khi merge. Bật Inputs &quot;Có contract test&quot; để xem cùng thay đổi này bị chặn ở đâu.
            </p>
          </>
        ),
        code: 'pact-test:@matcher',
      },
      (s) => {
        s.left = { title: 'Pact file (rút gọn): billing cần gì', tone: 'dns', lines: PACT };
        s.status = 'Thiếu: kỳ vọng của consumer nằm trong CI của provider';
        s.tone = 'kernel';
      },
    );

    r.step(
      {
        title: 'Quy tắc đổi API tương thích ngược',
        note: (
          <>
            <p>
              Thêm field: deploy luôn. Đổi tên, đổi kiểu, xoá: chia ba bước. <b>Expand</b>: trả cả field cũ lẫn field mới. <b>Migrate</b>:
              từng consumer chuyển sang field mới, deploy theo lịch của họ. <b>Contract</b>: chỉ xoá field cũ khi không còn phiên bản consumer
              nào đang chạy cần nó.
            </p>
            <p>
              Đây cũng là cách đổi schema DB không downtime (bài <a href="#/lesson/zero-downtime-migration">Migration không downtime</a>). Đổi
              lớn hơn nữa thì mở version mới (bài <a href="#/lesson/api-versioning">API versioning</a>).
            </p>
          </>
        ),
        code: 'handler:@old,@expand',
      },
      (s) => {
        s.left = { title: 'Expand: trả cả field cũ lẫn mới', tone: 'ok', lines: expandLines(ch === 'add' ? 'type' : ch) };
        s.tbl = rulesTable(ch);
      },
    );
  } else {
    /* ===== Có contract test ===== */
    r.step(
      {
        title: 'Billing viết pact test: chỉ field mình đọc',
        note: (
          <>
            <p>
              Từ quý trước, billing viết test bằng <b>Pact</b>. Test khai báo một tương tác: khi provider ở trạng thái &quot;order 42
              exists&quot;, <code>GET /orders/42</code> trả 200 với <code>id</code>, <code>total</code> (số), <code>customer_id</code> (chuỗi).
            </p>
            <p>
              Quan trọng: <b>chỉ</b> các field billing thật sự đọc, và so theo <b>kiểu</b> (<code>like(249000)</code> nghĩa là &quot;một số
              nguyên bất kỳ&quot;), không so giá trị. Kỳ vọng càng tối thiểu, provider càng tự do thay phần còn lại.
            </p>
          </>
        ),
        code: 'pact-test:@interaction,@state,@matcher',
      },
      (s) => {
        s.bil = { txt: '… pact test', tone: 'dns' };
        s.tbl = {
          title: 'Kỳ vọng tối thiểu của billing',
          head: ['field', 'matcher', 'nghĩa là'],
          rows: [
            ['id', 'like(42)', 'số nguyên bất kỳ'],
            ['total', 'like(249000)', 'số nguyên bất kỳ'],
            ['customer_id', 'like("c-9")', 'chuỗi bất kỳ'],
            ['status, created_at', '(không khai)', 'provider tự do'],
          ],
          hl: [1, 2],
          tone: 'dns',
        };
      },
    );

    r.step(
      {
        title: 'Chạy test: Pact mock server đóng vai provider',
        note: (
          <>
            <p>
              Pact dựng một mock server trên cổng ngẫu nhiên, trả đúng response đã khai. <code>OrderClient</code> <b>thật</b> của billing gọi
              vào đó, parse JSON, test assert <code>order.total == 249000</code>.
            </p>
            <p>
              Khác mock tay ở chỗ: mock này sinh ra từ kỳ vọng, và kỳ vọng đó sẽ được <b>chạy lại trên provider thật</b>. Nếu client gọi một
              path chưa khai, hoặc thiếu header, mock server trả lỗi và test đỏ.
            </p>
          </>
        ),
        code: 'pact-test:@mock,@call,@assert',
        log: log.app('pact mock server listening on 127.0.0.1:53147'),
      },
      (s) => {
        pkt('mock', 'GET /orders/42', 'dns', 135, 120);
      },
    );

    r.step(
      {
        title: 'Test xanh → ra pact file',
        note: (
          <>
            <p>
              Khi test qua, Pact ghi <code>billing-service-order-service.json</code>: danh sách tương tác, provider state và matching rules
              (bên trái là bản rút gọn). File này là <b>hợp đồng</b>: viết bởi consumer, mô tả tối thiểu cái consumer cần.
            </p>
            <p>Nó không phải schema đầy đủ của API, và không nên cố biến nó thành schema.</p>
          </>
        ),
        code: 'pact-test:@write',
        log: log.ok('billing: 1 interaction · pact written to pacts/billing-service-order-service.json'),
      },
      (s) => {
        hide();
        s.bil = { txt: '✓ pact file đã sinh', tone: 'dns' };
        s.left = { title: 'pacts/billing-service-order-service.json (rút gọn)', tone: 'dns', lines: PACT };
      },
    );

    r.step(
      {
        title: 'Publish pact lên broker, kèm version và branch',
        note: (
          <>
            <p>
              CI của billing đẩy pact lên <b>Pact Broker</b> (tự host <code>pactfoundation/pact-broker</code> hoặc PactFlow), gắn version =
              git sha <code>a1f9c2e</code> và branch <code>main</code>. Khi billing deploy production, CI gọi <code>record-deployment</code>.
            </p>
            <p>Nhờ vậy broker biết chính xác phiên bản nào của consumer đang chạy ở môi trường nào, và mỗi phiên bản cần gì.</p>
          </>
        ),
        code: ci(CI.cTest, CI.publish, CI.cRecord),
        log: log.app('pact-broker publish · billing-service a1f9c2e · branch main'),
      },
      (s) => {
        s.wires.bil = true;
        pkt('pact-b', 'pact', 'dns', 262, 182);
        s.broker = [['billing-service', 'a1f9c2e', 'production']];
        s.brokerHl = [0];
        s.bil = { txt: '✓ prod a1f9c2e', tone: 'app' };
      },
    );

    r.step(
      {
        title: 'Mobile cũng publish pact của mình',
        note: (
          <>
            <p>
              Mobile khai <code>status</code> và <code>total</code>. Với app, mỗi bản phát hành trên store là một version:{' '}
              <code>4.7.2</code> đang được 100% người dùng dùng, CI gọi <code>record-release</code> khi phát hành.
            </p>
            <p>
              Broker giờ có ma trận: consumer × version × môi trường. Đây chính là câu trả lời cho câu hỏi &quot;ai đang đọc field nào&quot;
              mà trước đó không ai có.
            </p>
          </>
        ),
        log: log.app('pact-broker publish · mobile-app 4.7.2 · record-release production'),
      },
      (s) => {
        s.wires.mob = true;
        pkt('pact-m', 'pact', 'dns', 262, 70);
        s.broker = [
          ['billing-service', 'a1f9c2e', 'production'],
          ['mobile-app', '4.7.2', 'production'],
        ];
        s.brokerHl = [1];
        s.mob = { txt: '✓ prod 4.7.2', tone: 'app' };
      },
    );

    r.step(
      {
        title: 'PR #482 của provider: CI tải pact về để verify',
        note: (
          <>
            <p>
              Sau unit và integration, CI của order-service chạy bước <b>verify</b>. Nó hỏi broker: cho tôi pact của các consumer ở branch{' '}
              <code>main</code> và các version <b>đang deploy/phát hành</b> (selectors <code>{SEL}</code>).
            </p>
            <p>
              Lấy theo môi trường chứ không chỉ bản mới nhất: bản consumer đang chạy production mới là bản sẽ gọi provider ngay sau khi
              deploy.
            </p>
          </>
        ),
        code: ci(CI.verify, CI.sel),
        log: log.app('verifier: fetched 2 pacts (billing-service a1f9c2e, mobile-app 4.7.2)'),
      },
      (s) => {
        s.ci.verify = 'run';
        s.wires.ver = true;
        pkt('pact-v', 'pact ×2', 'dns', 700, 126);
        s.brokerHl = [0, 1];
        s.clock = 'Thứ 2 10:41';
      },
    );

    r.step(
      {
        title: 'Provider state rồi replay request vào app thật',
        note: (
          <>
            <p>
              Với mỗi tương tác, verifier gọi hook &quot;provider state&quot; <code>order 42 exists</code>: code test của order-service chèn
              đơn 42 vào DB test. Rồi nó gửi đúng request trong pact tới <b>order-service thật</b> (build từ PR #482), không phải mock.
            </p>
            <p>
              Response thật được so với matching rules: field nào consumer khai thì phải có và đúng kiểu; field thừa bị bỏ qua. Không có
              staging, không có service khác chạy kèm, tốn khoảng 1 phút.
            </p>
          </>
        ),
        code: ci(CI.verify),
        log: log.app("provider state 'order 42 exists' → INSERT orders(id=42) · replay GET /orders/42"),
      },
      (s) => {
        pkt('pact-v', 'GET /orders/42', 'dns', 835, 255);
        s.left = { title: 'Response thật của PR #482', tone: breaking ? 'danger' : 'ok', lines: diffLines(ch) };
      },
    );

    const fails: number[] = ch === 'type' ? [0, 3] : ch === 'rename' ? [1] : [];
    r.step(
      {
        title: breaking ? 'Verify đỏ: chỉ ra đúng consumer và field' : 'Verify xanh: cả hai consumer đều thoả',
        note: breaking ? (
          <>
            <p>
              {ch === 'type' ? (
                <>
                  Billing và mobile đều khai <code>$.total</code> là số; response thật trả object. Verifier báo:{' '}
                  <code>Expected 249000 (Integer) but received Hash</code>, kèm tên consumer, version và tương tác.
                </>
              ) : (
                <>
                  Billing khai <code>$.customer_id</code>; response thật không có field đó. Mobile vẫn xanh vì không đọc nó. Lỗi chỉ ra đúng
                  một consumer bị ảnh hưởng.
                </>
              )}
            </p>
            <p>Kết quả verify được publish ngược lên broker, gắn với version provider <code>7c3e91a</code> của PR.</p>
          </>
        ) : (
          <>
            <p>
              Response thật có thêm <code>currency</code>, nhưng không pact nào khai về nó, nên bị bỏ qua. Các field được khai (
              <code>total</code> số, <code>customer_id</code> chuỗi, <code>status</code> chuỗi) đều còn nguyên.
            </p>
            <p>Đây là bằng chứng, không còn là phỏng đoán: thay đổi này không làm vỡ phiên bản consumer nào đang chạy.</p>
          </>
        ),
        code: ci(CI.verify),
        log: breaking
          ? log.warn(`verify: ${fails.length} failure(s) · ${ch === 'type' ? '$.total type mismatch' : '$.customer_id missing'}`)
          : log.ok('verify: 2 pacts · 2 interactions · all passed'),
      },
      (s) => {
        hide();
        s.ci.verify = breaking ? 'fail' : 'ok';
        s.mob = mobBreaks ? { txt: '✕ pact: total', tone: 'danger' } : { txt: '✓ pact thoả', tone: 'ok' };
        s.bil = breaking ? { txt: `✕ pact: ${ch === 'type' ? 'total' : 'customer_id'}`, tone: 'danger' } : { txt: '✓ pact thoả', tone: 'ok' };
        s.tbl = {
          title: 'Verify pact trên response của PR #482',
          head: ['consumer', 'field', 'cần', 'PR trả', ''],
          rows: [
            ['billing', 'total', 'số', ch === 'type' ? 'object' : 'số', ch === 'type' ? '✕' : '✓'],
            ['billing', 'customer_id', 'chuỗi', ch === 'rename' ? 'không có' : 'chuỗi', ch === 'rename' ? '✕' : '✓'],
            ['mobile', 'status', 'chuỗi', 'chuỗi', '✓'],
            ['mobile', 'total', 'số', ch === 'type' ? 'object' : 'số', ch === 'type' ? '✕' : '✓'],
            ['(field thừa)', ch === 'add' ? 'currency…' : 'created_at…', '-', 'bỏ qua', '✓'],
          ],
          hl: fails,
          tone: breaking ? 'danger' : 'ok',
        };
        s.status = breaking ? `Verify đỏ: ${fails.length} kỳ vọng của consumer bị vi phạm` : 'Verify xanh: mọi consumer đang chạy đều thoả';
        s.tone = breaking ? 'danger' : 'ok';
      },
    );

    r.step(
      {
        title: breaking ? 'can-i-deploy: không' : 'can-i-deploy: có',
        note: (
          <>
            <p>
              <code>can-i-deploy</code> hỏi broker: version <code>7c3e91a</code> của order-service đã được verify thành công với{' '}
              <b>mọi consumer đang ở production</b> chưa? Đây là cổng chặn trong pipeline, đặt trước bước deploy.
            </p>
            <p>
              {breaking
                ? 'Câu trả lời là không, PR không merge được. Không có request thật nào bị hỏng, không có ai bị gọi dậy lúc 2 giờ sáng.'
                : 'Câu trả lời là có. Pipeline đi tiếp tới deploy.'}
            </p>
          </>
        ),
        code: ci(CI.cani),
        log: breaking ? log.warn('can-i-deploy: Computer says no ¯\\_(ツ)_/¯') : log.ok('can-i-deploy: Computer says yes \\o/'),
      },
      (s) => {
        s.ci.cani = breaking ? 'fail' : 'ok';
        s.left = {
          title: '$ pact-broker can-i-deploy --to-environment production',
          tone: breaking ? 'danger' : 'ok',
          lines: [
            { t: '--pacticipant order-service --version 7c3e91a' },
            { t: 'CONSUMER        | C.VERSION | SUCCESS?' },
            { t: `billing-service | a1f9c2e   | ${breaking ? 'false' : 'true'}`, k: breaking ? 'del' : undefined },
            { t: `mobile-app      | 4.7.2     | ${mobBreaks ? 'false' : 'true'}`, k: mobBreaks ? 'del' : undefined },
            { t: '' },
            { t: breaking ? 'Computer says no ¯\\_(ツ)_/¯' : 'Computer says yes \\o/', k: 'hl' },
          ],
        };
        s.deploy = breaking ? 'PR #482 bị chặn' : 'sẵn sàng deploy';
        s.deployTone = breaking ? 'danger' : 'ok';
      },
    );

    if (breaking) {
      r.step(
        {
          title: 'Bị chặn trước khi merge: 0 request hỏng',
          note: (
            <>
              <p>
                So với không có contract test: lỗi được phát hiện ở PR (10:45) thay vì ở production (14:29), bởi CI chứ không phải bởi khách
                hàng. Thông báo lỗi chỉ ra consumer, version, field, nên dev order biết phải nói chuyện với đội nào.
              </p>
              <p>Nhưng việc hỗ trợ đa tiền tệ vẫn phải làm. Contract test không cấm thay đổi; nó buộc thay đổi đi theo đúng trình tự.</p>
            </>
          ),
        },
        (s) => {
          s.tbl = rulesTable(ch);
          s.status = '0 người dùng bị ảnh hưởng · cần làm lại theo expand → migrate → contract';
          s.tone = 'kernel';
          s.clock = 'Thứ 2 10:45';
        },
      );

      r.step(
        {
          title: 'Expand: thêm field mới, giữ field cũ',
          note: (
            <>
              <p>
                PR #485 giữ nguyên{' '}
                {ch === 'type' ? (
                  <>
                    <code>total</code> là số và thêm <code>total_money</code>
                  </>
                ) : (
                  <>
                    <code>customer_id</code> và thêm <code>customerId</code>
                  </>
                )}
                . Với hợp đồng, đây chỉ là <b>thêm field</b>, nên verify xanh với cả hai consumer, can-i-deploy nói có. Deploy v3.13.
              </p>
              <p>Cái giá: trong một thời gian response có hai field cùng nghĩa, và provider phải giữ chúng khớp nhau.</p>
            </>
          ),
          code: 'handler:@old,@expand',
          log: log.ok('verify 2/2 passed · can-i-deploy yes · deploy order-service v3.13'),
        },
        (s) => {
          s.ci = { unit: 'ok', integ: 'ok', verify: 'ok', cani: 'ok' };
          s.pr = 'PR #485 → v3.13 (expand)';
          s.deploy = 'prod: v3.13 (expand)';
          s.deployTone = 'ok';
          s.left = { title: 'GET /orders/42 · v3.13 (expand)', tone: 'ok', lines: expandLines(ch) };
          s.mob = { txt: '✓ prod 4.7.2', tone: 'app' };
          s.bil = { txt: '✓ prod a1f9c2e', tone: 'app' };
          s.tbl = phaseTable(ch, 0);
          s.status = 'Expand xong: response có cả field cũ và mới';
          s.tone = 'ok';
          s.clock = 'Thứ 3 11:00';
        },
      );

      r.step(
        {
          title: 'Migrate: billing chuyển sang field mới',
          note: (
            <>
              <p>
                Đội billing đổi client sang đọc <code>{ch === 'type' ? 'total_money' : 'customerId'}</code>, cập nhật pact test, publish pact
                mới ở version <code>b77d013</code>. CI của billing cũng chạy <code>can-i-deploy</code>: order-service v3.13 có trả field mới
                không? Có. Deploy, <code>record-deployment</code>.
              </p>
              <p>
                Contract test bảo vệ cả hai chiều: consumer cũng không deploy được nếu đòi một field mà provider ở production chưa có.
              </p>
            </>
          ),
          code: ci(CI.publish, CI.cRecord),
          log: log.app('billing-service b77d013 · reads ' + (ch === 'type' ? 'total_money' : 'customerId') + ' · deployed'),
        },
        (s) => {
          s.wires.bil = true;
          pkt('pact-b', 'pact mới', 'dns', 262, 182);
          s.broker = [
            ['billing-service', 'b77d013', 'production'],
            ['mobile-app', '4.7.2', 'production'],
          ];
          s.brokerHl = [0];
          s.bil = { txt: '✓ prod b77d013 (mới)', tone: 'ok' };
          s.tbl = phaseTable(ch, 1);
          s.clock = 'Thứ 4 15:00';
        },
      );

      r.step(
        {
          title: 'Migrate: mobile 4.8 dùng field mới, nhưng 4.7 vẫn còn',
          note: (
            <>
              <p>
                Mobile phát hành 4.8.0 đọc field mới. Sau 1 tuần, 69% người dùng đã cập nhật, <b>31% vẫn ở 4.7.2</b>. Với backend, rollout
                kết thúc khi pod cuối cùng thay xong; với app, nó kéo dài hàng tuần, có khi hàng tháng.
              </p>
              <p>Broker giữ cả hai phiên bản ở trạng thái released, vì cả hai đều đang gọi order-service.</p>
            </>
          ),
          log: log.app('mobile-app 4.8.0 record-release · adoption 69% after 7 days'),
        },
        (s) => {
          hide();
          pkt('pact-m', 'pact 4.8', 'dns', 262, 70);
          s.broker = [
            ['billing-service', 'b77d013', 'production'],
            ['mobile-app', '4.7.2', 'production (31%)'],
            ['mobile-app', '4.8.0', 'production (69%)'],
          ];
          s.brokerHl = [1, 2];
          s.mob = { txt: '4.8 mới · 4.7 còn 31%', tone: 'kernel' };
          s.clock = 'Tuần +1';
        },
      );

      r.step(
        {
          title: 'Thử xoá field cũ sớm: can-i-deploy chặn',
          note: (
            <>
              <p>
                Một dev mở PR #497 xoá <code>{ch === 'type' ? 'total' : 'customer_id'}</code> cũ cho gọn. Verify chạy với cả 4.7.2 và 4.8.0:{' '}
                {ch === 'type' ? '4.7.2 vẫn khai total là số, đỏ.' : 'billing b77d013 và mobile đều không còn cần customer_id, xanh.'}
              </p>
              <p>
                {ch === 'type'
                  ? 'Không cần ai nhớ "còn bản app cũ đấy": broker nhớ thay. PR bị chặn cho tới khi 4.7.2 không còn được hỗ trợ.'
                  : 'Vì billing là consumer duy nhất của customer_id và đã chuyển xong, contract được phép ngay. Đổi tên ít rủi ro hơn đổi kiểu khi số consumer phụ thuộc ít.'}
              </p>
            </>
          ),
          code: ci(CI.verify, CI.cani),
          log:
            ch === 'type'
              ? log.warn('PR #497 · verify mobile-app 4.7.2: $.total missing · can-i-deploy no')
              : log.ok('PR #497 · verify 3 pacts passed · can-i-deploy yes'),
        },
        (s) => {
          hide();
          s.pr = 'PR #497 → v3.14 (contract)';
          s.ci = { unit: 'ok', integ: 'ok', verify: ch === 'type' ? 'fail' : 'ok', cani: ch === 'type' ? 'fail' : 'ok' };
          s.deploy = ch === 'type' ? 'PR #497 bị chặn' : 'sẵn sàng deploy';
          s.deployTone = ch === 'type' ? 'danger' : 'ok';
          s.brokerHl = ch === 'type' ? [1] : [0];
          s.mob = ch === 'type' ? { txt: '✕ 4.7.2 cần total', tone: 'danger' } : { txt: '✓ không đọc customer_id', tone: 'ok' };
          s.tbl = phaseTable(ch, 2);
          s.status = ch === 'type' ? 'Contract quá sớm: 31% người dùng còn đọc field cũ' : 'Không phiên bản nào còn đọc field cũ';
          s.tone = ch === 'type' ? 'danger' : 'ok';
        },
      );

      r.step(
        {
          title: ch === 'type' ? 'Chờ bản app cũ rút lui' : 'Đo thật trước khi xoá',
          note:
            ch === 'type' ? (
              <>
                <p>
                  Mobile đặt <b>min supported version</b> = 4.8.0: bản 4.7 hiện màn hình bắt cập nhật. Sau 6 tuần, 4.7.2 còn dưới 0,5% phiên,
                  đội mobile gọi <code>record-support-ended</code> cho 4.7.2. Broker không còn đưa pact của nó vào verify.
                </p>
                <p>Bước contract của API cho app di động thường tính bằng tháng. Lên kế hoạch cho nó ngay từ lúc expand.</p>
              </>
            ) : (
              <>
                <p>
                  Pact chỉ biết các consumer <b>có</b> pact. Trước khi xoá, đội order vẫn kiểm access log: 7 ngày qua không request nào từ
                  client lạ (script nội bộ, đối tác) dùng endpoint này. Có thì phải báo trước.
                </p>
                <p>Header <code>Deprecation</code> / <code>Sunset</code> (RFC 8594) giúp báo cho các client mà mình không biết mặt.</p>
              </>
            ),
          log: ch === 'type' ? log.app('mobile-app 4.7.2 record-support-ended · share 0.4%') : log.ok('access log 7d · unknown clients: 0'),
        },
        (s) => {
          if (ch === 'type') {
            s.broker = [
              ['billing-service', 'b77d013', 'production'],
              ['mobile-app', '4.7.2', 'hết hỗ trợ'],
              ['mobile-app', '4.8.0', 'production (99%)'],
            ];
            s.brokerHl = [1];
            s.mob = { txt: '✓ 4.8 · 99,6% phiên', tone: 'ok' };
            s.clock = 'Tuần +6';
          }
        },
      );

      r.step(
        {
          title: 'Contract: xoá field cũ, verify xanh',
          note: (
            <>
              <p>
                Chạy lại PR #497: verify với billing <code>b77d013</code> và mobile <code>4.8.0</code> đều xanh, can-i-deploy nói có. Deploy
                v3.14. Response giờ chỉ còn field mới.
              </p>
              <p>
                Tổng thời gian từ PR đầu tiên tới khi xong: {ch === 'type' ? '6 tuần' : '2 ngày'}. Số request hỏng: 0. So với cách
                &quot;đổi thẳng&quot;: 33 phút sự cố và 1.240 hoá đơn phải xử lý tay.
              </p>
            </>
          ),
          code: ci(CI.cani, CI.pRecord),
          log: log.ok('can-i-deploy yes · deploy order-service v3.14 · record-deployment production'),
        },
        (s) => {
          s.ci = { unit: 'ok', integ: 'ok', verify: 'ok', cani: 'ok' };
          s.deploy = 'prod: v3.14 (contract)';
          s.deployTone = 'ok';
          s.left = { title: 'GET /orders/42 · v3.14 (contract xong)', tone: 'ok', lines: contractLines(ch) };
          s.mob = { txt: ch === 'type' ? '✓ 4.8 đọc total_money' : '✓ không đổi', tone: 'ok' };
          s.bil = { txt: '✓ đọc field mới', tone: 'ok' };
          s.broker = [
            ['billing-service', 'b77d013', 'production'],
            ['mobile-app', '4.8.0', 'production'],
          ];
          s.brokerHl = [];
          s.tbl = phaseTable(ch, 3);
          s.status = 'Đổi hợp đồng xong, 0 request hỏng';
          s.tone = 'ok';
          s.clock = ch === 'type' ? 'Tuần +6' : 'Thứ 4 16:00';
        },
      );
    } else {
      r.step(
        {
          title: 'Merge, deploy, record-deployment',
          note: (
            <>
              <p>
                PR merge, deploy v3.13 lúc 14:00, rồi CI gọi <code>record-deployment</code>. Broker ghi lại: production đang chạy order-service{' '}
                <code>7c3e91a</code>. Lần sau consumer nào muốn deploy, <code>can-i-deploy</code> của họ sẽ kiểm với đúng version này.
              </p>
              <p>Hai consumer nhận JSON có thêm <code>currency</code>, không ai vỡ, đúng như verify đã chứng minh.</p>
            </>
          ),
          code: ci(CI.pRecord),
          log: log.ok('deploy order-service v3.13 · record-deployment production'),
        },
        (s) => {
          s.deploy = 'prod: v3.13 (14:04)';
          s.deployTone = 'ok';
          s.left = { title: 'GET /orders/42 · v3.13 (production)', tone: 'ok', lines: diffLines(ch) };
          pkt('resp', '200 v3.13', 'ok', 300, LANE_Y);
          s.mob = { txt: '✓ hiện 249.000 ₫', tone: 'ok' };
          s.bil = { txt: '✓ lập hoá đơn', tone: 'ok' };
          s.clock = 'Thứ 2 14:04';
        },
      );

      r.step(
        {
          title: 'Tolerant reader: vì sao thêm field an toàn',
          note: (
            <>
              <p>
                Consumer chỉ đọc field mình cần, bỏ qua phần còn lại. Pact khuyến khích điều đó: matcher chỉ kiểm field được khai, field thừa
                không làm verify đỏ. Mặc định Jackson trong Spring Boot, <code>System.Text.Json</code>, <code>encoding/json</code>,{' '}
                <code>serde</code> đều bỏ qua field lạ.
              </p>
              <p>
                Ngoại lệ: consumer cấu hình đọc chặt (<code>FAIL_ON_UNKNOWN_PROPERTIES = true</code>,{' '}
                <code>#[serde(deny_unknown_fields)]</code>) hoặc schema JSON có <code>additionalProperties: false</code>. Khi đó thêm field
                cũng làm vỡ.
              </p>
            </>
          ),
          code: 'handler:@add',
        },
        (s) => {
          hide();
          s.tbl = rulesTable(ch);
        },
      );

      r.step(
        {
          title: 'Pact cho biết field nào không ai dùng',
          note: (
            <>
              <p>
                Tuần sau, đội order muốn xoá <code>created_at</code>. Thay vì hỏi trên Slack, họ xoá thử trong PR: verify vẫn xanh vì không
                pact nào khai <code>created_at</code>. Broker trả lời câu hỏi &quot;ai đang dùng field này&quot; bằng dữ liệu.
              </p>
              <p>
                Giới hạn: broker chỉ biết consumer <b>có</b> pact. Script của đội data, đối tác ngoài, công cụ nội bộ có thể vẫn đọc nó. Kiểm
                thêm access log và báo trước bằng header <code>Deprecation</code> / <code>Sunset</code>.
              </p>
            </>
          ),
          log: log.ok('PR #490 remove created_at · verify 2/2 passed'),
        },
        (s) => {
          s.left = {
            title: 'PR #490: xoá created_at',
            tone: 'ok',
            lines: [...diffLines(ch).slice(0, 6).map((l) => ({ t: l.t })), { t: '  "created_at": "2026-11-28T09:12:00Z"', k: 'del' }, { t: '}' }],
          };
          s.tbl = {
            title: 'Field nào có consumer khai trong pact?',
            head: ['field', 'billing', 'mobile', 'xoá được?'],
            rows: [
              ['total', '✓', '✓', 'không'],
              ['customer_id', '✓', '-', 'không'],
              ['status', '-', '✓', 'không'],
              ['currency', '-', '-', 'có (mới thêm)'],
              ['created_at', '-', '-', 'có, sau khi xem log'],
            ],
            hl: [4],
            tone: 'dns',
          };
        },
      );
    }
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Unit và integration test của provider kiểm <b>provider đúng theo ý provider</b>. Mock tay của consumer kiểm <b>consumer đúng với
            bản sao cũ</b> của provider. Contract test lấp khoảng giữa: consumer ghi kỳ vọng tối thiểu → pact → broker → CI của provider
            verify trên app thật → <code>can-i-deploy</code> trước khi deploy.
          </p>
          <p>
            Thêm field thì an toàn với tolerant reader; đổi tên, đổi kiểu, xoá thì đi expand → migrate → contract. Thử đổi Inputs: loại thay
            đổi khác nhau, có và không có contract test.
          </p>
        </>
      ),
    },
    (s) => {
      hide();
      s.status = contract ? 'Hợp đồng do consumer định nghĩa, kiểm trong CI của provider' : 'Không có contract test: lỗi hợp đồng lộ ở production';
      s.tone = contract ? 'ok' : breaking ? 'danger' : 'kernel';
    },
  );

  return r.frames;
}

function rulesTable(ch: Change): Tbl {
  return {
    title: 'Đổi response thế nào cho an toàn',
    head: ['thay đổi', 'phá vỡ?', 'cách làm'],
    rows: [
      ['thêm field', 'không*', 'deploy luôn'],
      ['đổi tên field', 'có', 'expand → migrate → contract'],
      ['đổi kiểu field', 'có', 'field mới song song'],
      ['xoá field', 'có', 'khi không pact nào cần'],
      ['thêm giá trị enum', 'có thể', 'consumer cần nhánh default'],
    ],
    hl: ch === 'add' ? [0] : ch === 'rename' ? [1] : [2],
    tone: 'kernel',
  };
}

function phaseTable(ch: Change, at: number): Tbl {
  const nf = ch === 'type' ? 'total_money' : 'customerId';
  const of = ch === 'type' ? 'total' : 'customer_id';
  return {
    title: `Expand → migrate → contract (${of} → ${nf})`,
    head: ['giai đoạn', 'provider trả', 'consumer đọc'],
    rows: [
      ['1. expand', 'cũ + mới', 'cũ'],
      ['2. migrate billing', 'cũ + mới', 'billing: mới'],
      ['3. migrate mobile', 'cũ + mới', ch === 'type' ? '4.8 mới, 4.7 cũ' : 'không đọc'],
      ['4. contract', 'chỉ mới', 'mới'],
    ],
    hl: [at],
    tone: at === 2 && ch === 'type' ? 'danger' : 'ok',
  };
}

/* ---------------- Hình ---------------- */

const CI_LABEL: Record<keyof S['ci'], string> = {
  unit: 'unit · 312 test',
  integ: 'integration · Postgres',
  verify: 'verify pact',
  cani: 'can-i-deploy',
};
const CI_MARK: Record<CI, string> = { idle: '○ ', run: '… ', ok: '✓ ', fail: '✕ ', none: '– ' };
const CI_TONE: Record<CI, Tone> = { idle: 'muted', run: 'kernel', ok: 'ok', fail: 'danger', none: 'muted' };

function LinesPanel({ x, y, w, h, p }: { x: number; y: number; w: number; h: number; p: Panel }) {
  const bg = (k?: JLine['k']) =>
    k === 'add'
      ? 'color-mix(in srgb, var(--c-ok) 22%, transparent)'
      : k === 'del'
        ? 'color-mix(in srgb, var(--c-danger) 20%, transparent)'
        : k === 'hl'
          ? 'color-mix(in srgb, var(--c-kernel) 22%, transparent)'
          : undefined;
  return (
    <Html x={x} y={y} w={w} h={h}>
      <div className={`minitable tone-${p.tone}`}>
        <div className="minitable-title">{p.title}</div>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.45, padding: '4px 6px', whiteSpace: 'pre-wrap' }}>
          {p.lines.map((l, i) => (
            <div key={i} style={{ background: bg(l.k), textDecoration: l.k === 'del' ? 'line-through' : undefined, minHeight: '1.45em' }}>
              {(l.k === 'add' ? '+ ' : l.k === 'del' ? '- ' : '  ') + l.t}
            </div>
          ))}
        </div>
      </div>
    </Html>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const keys: (keyof S['ci'])[] = ['unit', 'integ', 'verify', 'cani'];
  return (
    <Stage label="Contract testing: consumer, Pact Broker và provider">
      {/* Consumers */}
      <Box x={20} y={20} w={210} h={100} title="mobile-app" sub="consumer · iOS/Android" tone={s.mob.tone === 'danger' ? 'danger' : 'app'} active={s.mob.tone === 'danger'}>
        <text x={12} y={62} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          đọc: status, total
        </text>
        <text x={12} y={86} fontSize={15} fontWeight={700} className={`tone-${s.mob.tone} tone-text`}>
          {s.mob.txt}
        </text>
      </Box>
      <Box x={20} y={132} w={210} h={100} title="billing-service" sub="consumer · Java" tone={s.bil.tone === 'danger' ? 'danger' : 'app'} active={s.bil.tone === 'danger'}>
        <text x={12} y={62} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          đọc: total, customer_id
        </text>
        <text x={12} y={86} fontSize={15} fontWeight={700} className={`tone-${s.bil.tone} tone-text`}>
          {s.bil.txt}
        </text>
      </Box>

      {/* Broker */}
      <Box x={290} y={20} w={380} h={212} title="Pact Broker" sub="pact · kết quả verify · môi trường" tone="dns" dim={!s.broker.length}>
        {!s.broker.length && (
          <text x={190} y={130} fontSize={14} textAnchor="middle" style={{ fill: 'var(--muted)' }}>
            {frame.state.ci.verify === 'none' ? 'chưa dùng' : 'chưa có pact nào'}
          </text>
        )}
      </Box>
      {s.broker.length > 0 && (
        <Html x={302} y={66} w={356} h={160}>
          <MiniTable head={['consumer', 'version', 'môi trường']} rows={s.broker} highlight={s.brokerHl} tone="dns" />
        </Html>
      )}

      {/* Provider */}
      <Box x={730} y={20} w={210} h={212} title="order-service" sub="provider · Go API" tone={s.deployTone === 'danger' ? 'danger' : 'kernel'}>
        {keys.map((k, i) => (
          <Pill key={k} x={12} y={50 + i * 27} text={CI_MARK[s.ci[k]] + (s.ci[k] === 'none' ? `${CI_LABEL[k]} (chưa có)` : CI_LABEL[k])} tone={CI_TONE[s.ci[k]]} solid={s.ci[k] === 'fail'} />
        ))}
        <text x={12} y={175} fontSize={15} fontWeight={700} className={`tone-${s.deployTone} tone-text`}>
          {s.deploy}
        </text>
        <text x={12} y={198} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {s.pr}
        </text>
      </Box>

      {/* Dây */}
      <Wire from={[230, 70]} to={[290, 70]} tone="dns" dashed arrow="end" active={s.wires.mob} />
      <Wire from={[230, 182]} to={[290, 182]} tone="dns" dashed arrow="end" active={s.wires.bil} />
      <Wire from={[670, 126]} to={[730, 126]} tone="dns" dashed arrow="end" active={s.wires.ver} />
      <Wire from={[730, LANE_Y]} to={[230, LANE_Y]} tone="muted" dashed arrow="end" />
      <Packet key={s.pkt.k} x={s.pkt.x} y={s.pkt.y} layers={[{ text: s.pkt.text, tone: s.pkt.tone }]} visible={s.pkt.on} />

      {/* Bảng dưới */}
      <LinesPanel x={20} y={270} w={450} h={196} p={s.left} />
      <Html x={486} y={270} w={454} h={196}>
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
      <h2>Vì sao cần contract test</h2>
      <p>
        Khi hệ thống chia thành nhiều service, mỗi service có test riêng, CI riêng, lịch deploy riêng. Unit test và integration test của
        provider kiểm provider làm đúng <i>theo ý provider</i>. Consumer thường test với một mock tay chép từ response cũ. Hai bên đều xanh,
        còn khoảng nối giữa hai bên (hình dạng JSON, kiểu dữ liệu, field nào bắt buộc) không ai kiểm cho tới khi request thật chạm vào
        production.
      </p>
      <p>
        E2E trên staging về lý thuyết bắt được, nhưng chậm (hàng chục phút), giòn (flaky do dữ liệu, mạng, service khác đang deploy), cần
        dựng đủ mọi service, và số kịch bản tăng theo số cặp service. Contract test thay phần lớn E2E bằng các kiểm tra từng cặp, chạy trong
        vài phút, không cần môi trường chung.
      </p>

      <h2>Cách hoạt động (consumer-driven, Pact)</h2>
      <ol>
        <li>
          <b>Consumer</b> viết test: &quot;khi provider ở trạng thái X, request Y trả response có các field Z với kiểu này&quot;. Chỉ khai
          những gì consumer thật sự đọc, so theo kiểu (<code>like</code>, <code>eachLike</code>, <code>regex</code>) thay vì giá trị cụ thể.
        </li>
        <li>Pact chạy mock server từ kỳ vọng đó; code client thật của consumer gọi vào. Test xanh thì sinh ra <b>pact file</b> JSON.</li>
        <li>
          CI của consumer <code>publish</code> pact lên <b>broker</b> kèm version (git sha) và branch, và <code>record-deployment</code> /{' '}
          <code>record-release</code> khi deploy hay phát hành.
        </li>
        <li>
          CI của <b>provider</b> tải pact theo selector (<code>mainBranch</code>, <code>deployedOrReleased</code>), gọi hook provider state
          để dựng dữ liệu, replay từng request vào app thật, so response với matching rules, publish kết quả về broker.
        </li>
        <li>
          Trước khi deploy, cả hai bên chạy <code>can-i-deploy --to-environment production</code>: version này đã được verify với mọi bên
          kia đang chạy ở production chưa?
        </li>
      </ol>

      <h2>So sánh các cách kiểm hợp đồng</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Mock tay</th>
            <th>E2E staging</th>
            <th>Kiểm schema (OpenAPI diff, buf)</th>
            <th>Consumer-driven contract</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Thời gian</td>
            <td>Giây</td>
            <td>10–60 phút</td>
            <td>Giây</td>
            <td>1–3 phút</td>
          </tr>
          <tr>
            <td>Bắt đổi kiểu / xoá field</td>
            <td>Không (mock không đổi theo)</td>
            <td>Nếu có kịch bản chạm tới</td>
            <td>Có, nếu schema sinh từ code</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>Biết field nào có người dùng</td>
            <td>Không</td>
            <td>Không</td>
            <td>Không: báo mọi thay đổi như nhau</td>
            <td>Có, theo từng consumer và version</td>
          </tr>
          <tr>
            <td>Cần môi trường chung</td>
            <td>Không</td>
            <td>Có</td>
            <td>Không</td>
            <td>Không (chỉ cần broker)</td>
          </tr>
          <tr>
            <td>Hợp nhất</td>
            <td>Không nên dùng cho biên service</td>
            <td>Vài luồng tiền chính</td>
            <td>API public, protobuf/gRPC</td>
            <td>API nội bộ có consumer biết mặt</td>
          </tr>
        </tbody>
      </table>
      <p>
        Với gRPC, <code>buf breaking</code> đã bắt rất tốt các thay đổi phá vỡ ở mức wire (đổi số field, đổi kiểu), vì protobuf có quy tắc
        tương thích rõ ràng (bài <a href="#/lesson/grpc">gRPC</a>). Với REST/JSON, kết hợp <code>oasdiff breaking</code> trên OpenAPI sinh từ
        code và Pact cho các consumer nội bộ là cách phổ biến. Có thêm biến thể &quot;bi-directional&quot;: provider đưa OpenAPI, consumer đưa
        pact, broker so hai bên mà không cần replay.
      </p>

      <h2>Quy tắc đổi API tương thích ngược</h2>
      <ul>
        <li>
          <b>An toàn</b>: thêm field ở response, thêm endpoint, thêm field <i>tuỳ chọn</i> ở request, nới ràng buộc ở request.
        </li>
        <li>
          <b>Phá vỡ</b>: xoá hoặc đổi tên field, đổi kiểu, đổi nghĩa (đơn vị tiền, múi giờ), thêm field <i>bắt buộc</i> ở request, siết
          validation, đổi mã lỗi, đổi thứ tự phân trang.
        </li>
        <li>
          <b>Có thể phá vỡ</b>: thêm giá trị enum (consumer switch không có default), thêm field ở response với consumer đọc chặt.
        </li>
        <li>
          Đổi phá vỡ thì <b>expand → migrate → contract</b>: trả cả cũ lẫn mới, từng consumer chuyển dần, chỉ xoá cái cũ khi broker (và access
          log) xác nhận không còn ai cần. Không làm được thì mở version mới (bài <a href="#/lesson/api-versioning">API versioning</a>, cách
          đặt tên và hình dạng tài nguyên ở bài <a href="#/lesson/rest-api-design">REST API design</a>).
        </li>
        <li>
          Phía consumer: là <b>tolerant reader</b>. Chỉ đọc field cần, bỏ qua field lạ, có nhánh mặc định cho enum.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Pact khai toàn bộ response</b> chép từ Postman, so theo giá trị: provider đổi bất kỳ thứ gì cũng đỏ, đội provider ghét contract
          test và tắt nó. Khai tối thiểu, so theo kiểu.
        </li>
        <li>
          <b>Chỉ verify pact mới nhất</b> mà quên version đang chạy ở production (đặc biệt app di động có nhiều bản cùng lúc). Dùng selector{' '}
          <code>deployedOrReleased</code> và luôn gọi <code>record-deployment</code>/<code>record-release</code>.
        </li>
        <li>
          <b>Có verify nhưng không có can-i-deploy</b>: kết quả đỏ nằm trên broker mà pipeline vẫn deploy.
        </li>
        <li>
          <b>Provider state dùng dữ liệu chung</b> của staging: test phụ thuộc thứ tự, flaky. Mỗi state tự dựng dữ liệu của mình.
        </li>
        <li>
          <b>Dùng contract test để kiểm logic nghiệp vụ</b> của provider (tính thuế đúng chưa): đó là việc của unit/integration test. Contract
          chỉ kiểm hình dạng và ý nghĩa giao tiếp.
        </li>
        <li>
          <b>Xoá field vì &quot;pact không ai khai&quot;</b> mà quên client không có pact (script, đối tác). Kiểm access log, gửi header{' '}
          <code>Deprecation</code>/<code>Sunset</code>.
        </li>
      </ul>

      <h2>Tự làm thử</h2>
      <pre>
        <code>{`# Broker tự host (Postgres + broker)
docker run -d -p 9292:9292 -e PACT_BROKER_DATABASE_URL=postgres://... pactfoundation/pact-broker

# Consumer: publish pact và ghi nhận deploy
pact-broker publish ./pacts --consumer-app-version $(git rev-parse --short HEAD) --branch main
pact-broker record-deployment --pacticipant billing-service --version a1f9c2e --environment production

# Provider: được deploy không?
pact-broker can-i-deploy --pacticipant order-service --version 7c3e91a --to-environment production

# Kiểm schema: OpenAPI và protobuf
oasdiff breaking openapi-main.yaml openapi-pr.yaml --fail-on ERR
buf breaking --against '.git#branch=main'`}</code>
      </pre>
      <p>
        Đặt các lệnh này vào pipeline ở bài <a href="#/lesson/cicd-deploy">CI/CD & chiến lược deploy</a>. Khi tách monolith thành nhiều
        service (bài <a href="#/lesson/monolith-microservices">Monolith và microservices</a>), contract test là thứ nên có trước service thứ
        ba.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'contract-testing',
  section: 'eng',
  order: 858,
  level: 'Middle',
  title: 'Contract testing giữa service',
  short: 'Consumer-driven, Pact, schema',
  summary:
    'Đổi một field làm vỡ service khác: kiểm thử hợp đồng do consumer định nghĩa, chạy trong CI của provider, và quy tắc đổi API tương thích ngược.',
  code: [
    { name: 'pact-test', lang: 'go', source: '', variants: PACT_TEST, caption: 'Consumer test của billing-service: sinh pact file' },
    { name: 'handler', lang: 'go', source: '', variants: HANDLER, caption: 'Handler của order-service ở giai đoạn expand' },
    { name: 'ci.yml', lang: 'yaml', source: CI_YML, caption: 'CI của consumer và provider: publish, verify, can-i-deploy' },
  ],
  inputs: [
    {
      key: 'change',
      label: 'Thay đổi ở provider',
      type: 'select',
      options: [
        { value: 'type', label: 'Đổi kiểu total: số → object' },
        { value: 'rename', label: 'Đổi tên customer_id → customerId' },
        { value: 'add', label: 'Thêm field currency' },
      ],
    },
    { key: 'contract', label: 'Có contract test (Pact)', type: 'toggle', hint: 'Consumer publish pact, CI của provider verify và chạy can-i-deploy' },
  ],
  defaults: { change: 'type', contract: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Consumer, response đang chạy' },
    { tone: 'kernel', label: 'Provider, CI' },
    { tone: 'dns', label: 'Pact, broker' },
    { tone: 'danger', label: 'Vỡ hợp đồng' },
    { tone: 'ok', label: 'Tương thích' },
  ],
};

export default lesson;
