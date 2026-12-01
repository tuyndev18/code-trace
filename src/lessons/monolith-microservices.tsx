import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Approach = 'bigbang' | 'strangler';
type Split = 'layer' | 'context';
type Team = '5' | '60';

interface Mod {
  name: string;
  tone: Tone;
  out: boolean;
  hl: boolean;
}
interface Tbl {
  name: string;
  tone: Tone;
  gone: boolean;
  hl: boolean;
}
interface Svc {
  name: string;
  db: string;
  tone: Tone;
  dashed: boolean;
  hl: boolean;
}
interface Wr {
  from: [number, number];
  to: [number, number];
  tone: Tone;
  dashed?: boolean;
  bend?: number;
}
interface Tab {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
  tone: Tone;
}
interface Gantt {
  title: string;
  rows: { label: string; from: number; to: number; tone: Tone }[];
  max: number;
  now: number;
}

interface S {
  mods: Mod[];
  monoDim: boolean;
  monoSub: string;
  tables: Tbl[];
  svcs: Svc[];
  nginx: boolean;
  proxyTitle: string;
  proxyTxt: string;
  toMono: boolean;
  toSvc: boolean;
  wires: Wr[];
  pkt: null | { at: [number, number]; text: string; tone: Tone; caption?: string };
  tab: Tab | null;
  gantt: Gantt | null;
  status: string;
  tone: Tone;
}

const MODS: [string, Tone][] = [
  ['Catalog', 'app'],
  ['Orders', 'kernel'],
  ['Payments', 'dns'],
  ['Users', 'net'],
  ['Shipping', 'hw'],
];
const TABLES: [string, Tone][] = [
  ['products', 'app'],
  ['prices', 'app'],
  ['stock', 'app'],
  ['orders', 'kernel'],
  ['payments', 'dns'],
  ['users', 'net'],
  ['shipments', 'hw'],
];

const SVC_LAYER: Svc[] = [
  { name: 'orders-svc', db: 'orders_db', tone: 'kernel', dashed: true, hl: false },
  { name: 'users-svc', db: 'users_db', tone: 'net', dashed: true, hl: false },
  { name: 'products-svc', db: 'products_db', tone: 'app', dashed: true, hl: false },
  { name: 'prices-svc', db: 'prices_db', tone: 'app', dashed: true, hl: false },
  { name: 'stock-svc', db: 'stock_db', tone: 'app', dashed: true, hl: false },
];
const SVC_CTX: Svc[] = [
  { name: 'Catalog', db: 'catalog_db', tone: 'app', dashed: true, hl: false },
  { name: 'Ordering', db: 'ordering_db', tone: 'kernel', dashed: true, hl: false },
  { name: 'Payments', db: 'payments_db', tone: 'dns', dashed: true, hl: false },
  { name: 'Identity', db: 'identity_db', tone: 'net', dashed: true, hl: false },
  { name: 'Shipping', db: 'shipping_db', tone: 'hw', dashed: true, hl: false },
];

/* Toạ độ */
const MONO = { x: 20, y: 84, w: 520, h: 110 };
const DB = { x: 20, y: 204, w: 520, h: 60 };
const modAt = (i: number): [number, number] => [79 + i * 102, 156];
const svcY = (i: number) => 84 + i * 36;
const svcAt = (i: number): [number, number] => [730, svcY(i) + 16];
const chainWire = (a: number, b: number, tone: Tone, dashed = false): Wr => ({
  from: [570, svcY(a) + 16],
  to: [570, svcY(b) + 16],
  tone,
  dashed,
  bend: 10 + (b - a) * 8,
});
const CDC: Wr = { from: [540, 236], to: [870, 116], tone: 'dns', dashed: true };
const CDC_BACK: Wr = { from: [870, 116], to: [540, 236], tone: 'dns', dashed: true };
const CALLBACK: Wr = { from: [570, 106], to: [540, 130], tone: 'danger' };

/* ---------------- Code ---------------- */

const SQL = `-- (1) Trang "Đơn của tôi" trong monolith: một câu JOIN chạm 4 module
SELECT o.id, o.created_at, u.email, p.name,
       pr.amount AS unit_price, s.status AS ship_status
FROM orders o
JOIN users u          ON u.id = o.user_id         -- Users
JOIN order_items i    ON i.order_id = o.id        -- Orders
JOIN products p       ON p.id = i.product_id      -- Catalog
JOIN prices pr        ON pr.product_id = p.id     -- Catalog: giá HIỆN TẠI, sai với đơn cũ
LEFT JOIN shipments s ON s.order_id = o.id        -- Shipping
WHERE o.user_id = $1 ORDER BY o.created_at DESC LIMIT 20;

-- (2) Đo kết dính: module nào GHI bảng nào (7 ngày log_statement = 'mod',
--     mỗi module kết nối với application_name riêng, log đã nạp vào bảng write_log)
SELECT tbl, app AS module, count(*) AS writes
FROM write_log GROUP BY tbl, app ORDER BY tbl, writes DESC;

-- (3) Trước khi xoá bảng khỏi DB chung: chứng minh không còn ai đọc
SELECT relname, seq_scan, idx_scan FROM pg_stat_user_tables
WHERE relname IN ('products', 'prices');   -- chụp 2 lần cách nhau 2 tuần: không được tăng
REVOKE SELECT ON products, prices FROM monolith_app;  -- chặn trước (đảo lại được), DROP sau
`;

const NGINX = `# nginx trước monolith: strangler fig, chuyển dần từng route
upstream monolith    { server monolith:8080; }
upstream catalog_svc { server catalog:8080; }

split_clients "\${cookie_sid}\${remote_addr}" $catalog_pool {  # cùng phiên → cùng đích
    25%  catalog_svc;                          # nấc hiện tại: 25%
    *    monolith;
}
server {
    listen 443 ssl;
    location /catalog/       { proxy_pass http://$catalog_pool; }  # đọc: chia dần
    location /admin/products { proxy_pass http://monolith; }       # ghi: chưa chuyển
    location /               { proxy_pass http://monolith; }       # mọi thứ khác
}
`;

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'catalog_client.go',
    source: `// catalog_client.go: Ordering gọi Catalog qua mạng (trước kia: catalog.FindByIDs(ids))
type CatalogClient struct {
	http     *http.Client // Transport bọc otelhttp: tự gắn header traceparent «trace»
	base     string
	snapshot SnapshotRepo
}

// Trả về mô hình CỦA Ordering, không để DTO của Catalog lọt ra ngoài
func (c *CatalogClient) ProductsForOrder(ctx context.Context, ids []int64) (map[int64]OrderLine, error) { «sig»
	ctx, cancel := context.WithTimeout(ctx, 300*time.Millisecond) // ngân sách thời gian «timeout»
	defer cancel()
	url := c.base + "/products?ids=" + joinIDs(ids) // 1 lời gọi theo lô, không phải N lời gọi «batch»
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil) «call»
	res, err := c.http.Do(req) «call»
	if err != nil || res.StatusCode != http.StatusOK { // timeout, 5xx, lỗi mạng «fallback»
		catalogDegraded.Inc()
		return c.snapshot.Find(ctx, ids) // dùng bản chụp cục bộ «fallback»
	}
	defer res.Body.Close()
	var dto []catalogProductDTO
	if err := json.NewDecoder(res.Body).Decode(&dto); err != nil {
		return nil, err
	}
	out := make(map[int64]OrderLine, len(dto))
	for _, p := range dto { // anti-corruption layer: dịch sang ngôn ngữ của Ordering «acl»
		out[p.ID] = OrderLine{SKU: p.Sku, Name: p.Title, UnitPrice: Money(p.Price.MinorUnits)} «acl»
	}
	return out, nil
}
`,
  },
  node: {
    file: 'catalogClient.ts',
    source: `// catalogClient.ts: Ordering gọi Catalog qua mạng (trước kia: catalog.findByIds(ids))
// fetch (undici) được OpenTelemetry instrument: tự gắn header traceparent «trace»
export class CatalogClient {
  constructor(private base: string, private snapshot: SnapshotRepo) {}

  // Trả về mô hình CỦA Ordering, không để DTO của Catalog lọt ra ngoài
  async productsForOrder(ids: number[]): Promise<Map<number, OrderLine>> { «sig»
    const url = \`\${this.base}/products?ids=\${ids.join(',')}\`; // 1 lời gọi theo lô «batch»
    let dto: CatalogProductDto[];
    try {
      const res = await fetch(url, { «call»
        signal: AbortSignal.timeout(300), // ngân sách thời gian 300 ms «timeout»
      });
      if (!res.ok) throw new Error(\`catalog \${res.status}\`);
      dto = await res.json();
    } catch {
      catalogDegraded.inc(); // timeout, 5xx, lỗi mạng «fallback»
      return this.snapshot.find(ids); // dùng bản chụp cục bộ «fallback»
    }
    // anti-corruption layer: dịch sang ngôn ngữ của Ordering «acl»
    return new Map(dto.map((p) => [p.id, { sku: p.sku, name: p.title, unitPrice: p.price.minorUnits }])); «acl»
  }
}
`,
  },
  java: {
    file: 'CatalogClient.java',
    source: `// CatalogClient.java: Ordering gọi Catalog qua mạng (trước kia: catalogService.findByIds(ids))
@Component
public class CatalogClient {
    private final RestClient http; // Builder của Spring Boot có Micrometer: tự gắn traceparent «trace»
    private final SnapshotRepo snapshot;

    public CatalogClient(RestClient.Builder b, SnapshotRepo snapshot) {
        var rf = new JdkClientHttpRequestFactory();
        rf.setReadTimeout(Duration.ofMillis(300)); // ngân sách thời gian «timeout»
        this.http = b.baseUrl("http://catalog").requestFactory(rf).build();
        this.snapshot = snapshot;
    }

    // Trả về mô hình CỦA Ordering, không để DTO của Catalog lọt ra ngoài
    public Map<Long, OrderLine> productsForOrder(List<Long> ids) { «sig»
        try {
            CatalogProductDto[] dto = http.get() «call»
                .uri("/products?ids={ids}", join(ids)) // 1 lời gọi theo lô «batch»
                .retrieve().body(CatalogProductDto[].class); «call»
            return Arrays.stream(dto).collect(toMap(CatalogProductDto::id, // anti-corruption layer «acl»
                p -> new OrderLine(p.sku(), p.title(), p.price().minorUnits()))); «acl»
        } catch (RestClientException e) { // timeout, 5xx, lỗi mạng «fallback»
            catalogDegraded.increment();
            return snapshot.find(ids); // dùng bản chụp cục bộ «fallback»
        }
    }
}
`,
  },
  csharp: {
    file: 'CatalogClient.cs',
    source: `// CatalogClient.cs: Ordering gọi Catalog qua mạng (trước kia: catalog.FindByIds(ids))
// HttpClient từ IHttpClientFactory + OpenTelemetry: tự gắn traceparent «trace»
public sealed class CatalogClient(HttpClient http, SnapshotRepo snapshot, ILogger<CatalogClient> log)
{
    // Trả về mô hình CỦA Ordering, không để DTO của Catalog lọt ra ngoài
    public async Task<Dictionary<long, OrderLine>> ProductsForOrder(IReadOnlyList<long> ids, CancellationToken ct) «sig»
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromMilliseconds(300)); // ngân sách thời gian «timeout»
        try
        {
            var dto = await http.GetFromJsonAsync<CatalogProductDto[]>( «call»
                $"/products?ids={string.Join(',', ids)}", cts.Token); // 1 lời gọi theo lô «batch»
            // anti-corruption layer: dịch sang ngôn ngữ của Ordering «acl»
            return dto!.ToDictionary(p => p.Id, p => new OrderLine(p.Sku, p.Title, p.Price.MinorUnits)); «acl»
        }
        catch (Exception e) when (e is HttpRequestException || (e is OperationCanceledException && !ct.IsCancellationRequested)) «fallback»
        {
            log.LogWarning("catalog degraded: {Err}", e.Message);
            return await snapshot.FindAsync(ids, ct); // dùng bản chụp cục bộ «fallback»
        }
    }
}
`,
  },
  rust: {
    file: 'catalog_client.rs',
    source: `// catalog_client.rs: Ordering gọi Catalog qua mạng (trước kia: catalog::find_by_ids(ids))
pub struct CatalogClient {
    http: ClientWithMiddleware, // reqwest-middleware + reqwest-tracing: tự gắn traceparent «trace»
    base: String,
    snapshot: SnapshotRepo,
}

impl CatalogClient {
    // Trả về mô hình CỦA Ordering, không để DTO của Catalog lọt ra ngoài
    pub async fn products_for_order(&self, ids: &[i64]) -> anyhow::Result<HashMap<i64, OrderLine>> { «sig»
        let url = format!("{}/products?ids={}", self.base, join(ids)); // 1 lời gọi theo lô «batch»
        let res = self.http.get(url)
            .timeout(Duration::from_millis(300)) // ngân sách thời gian «timeout»
            .send().await; «call»
        let dto: Vec<CatalogProductDto> = match res.map(|r| r.error_for_status()) {
            Ok(Ok(r)) => r.json().await?,
            _ => { // timeout, 5xx, lỗi mạng «fallback»
                tracing::warn!("catalog degraded");
                return self.snapshot.find(ids).await; // dùng bản chụp cục bộ «fallback»
            }
        };
        // anti-corruption layer: dịch sang ngôn ngữ của Ordering «acl»
        Ok(dto.into_iter().map(|p| (p.id, OrderLine { sku: p.sku, name: p.title, unit_price: p.price.minor_units })).collect()) «acl»
    }
}
`,
  },
};

/* ---------------- Build ---------------- */

function build(inputs: InputValues) {
  const ap: Approach = inputs.approach === 'bigbang' ? 'bigbang' : 'strangler';
  const sp: Split = inputs.split === 'layer' ? 'layer' : 'context';
  const team: Team = String(inputs.team) === '5' ? '5' : '60';
  const big = team === '60';
  const first = sp === 'context' ? 'Catalog' : 'products-svc';

  const r = recorder<S>({
    mods: MODS.map(([name, tone]) => ({ name, tone, out: false, hl: false })),
    monoDim: false,
    monoSub: '1 repo · 1 lần deploy · 480k dòng',
    tables: TABLES.map(([name, tone]) => ({ name, tone, gone: false, hl: false })),
    svcs: [],
    nginx: false,
    proxyTitle: 'Load balancer',
    proxyTxt: 'mọi request → monolith',
    toMono: true,
    toSvc: false,
    wires: [],
    pkt: null,
    tab: null,
    gantt: null,
    status: '',
    tone: 'app',
  });
  const s = r.state;
  const hlTables = (names: string[]) => s.tables.forEach((t) => (t.hl = names.includes(t.name)));
  const hlMods = (names: string[]) => s.mods.forEach((m) => (m.hl = names.includes(m.name)));

  /* ===== A. Hiện trạng và đo đạc ===== */
  r.step(
    {
      title: 'Monolith thương mại điện tử 6 năm tuổi',
      note: (
        <>
          <p>
            Một repo 480 nghìn dòng, năm module (Catalog, Orders, Payments, Users, Shipping) chạy chung một tiến trình, dùng chung một
            PostgreSQL 2 TB với 140 bảng (hình chỉ vẽ 7). Đỉnh 3.000 request/giây. Đội {big ? '60 người, chia 8 squad' : '5 người'}.
          </p>
          <p>
            Request <code>GET /orders/me</code> đi vào module Orders, gọi hàm của Users và Catalog trong cùng tiến trình, rồi chạy một câu
            SQL JOIN bảng của 4 module. Nhanh (12 ms) và nhất quán tuyệt đối, vì mọi thứ nằm trong một transaction.
          </p>
        </>
      ),
      code: 'monolith.sql:1-10',
      log: log.app('GET /orders/me 200 12ms · 1 query · 4 modules'),
    },
    (s) => {
      s.pkt = { at: modAt(1), text: 'GET /orders/me', tone: 'kernel' };
      hlMods(['Orders']);
      s.status = 'Monolith: 5 module, 1 database';
    },
  );

  r.step(
    {
      title: 'Đau ở đâu? Đo trước khi tách',
      note: big ? (
        <>
          <p>
            Câu hỏi đầu tiên không phải “tách thế nào” mà là “đang đau vì cái gì”. Với 60 người: build + test toàn bộ 42 phút, deploy mỗi
            tuần một lần theo release train, 23% đợt release bị hoãn vì lỗi ở module của squad khác, PR chờ merge trung bình 2,5 ngày.
          </p>
          <p>
            Đây là nỗi đau <b>tổ chức</b>: 8 squad không thể ra tính năng độc lập. Microservices giải quyết đúng loại đau này (deploy độc
            lập, sở hữu rõ ràng), nếu tách đúng đường.
          </p>
        </>
      ) : (
        <>
          <p>
            Với 5 người: build + test 7 phút, deploy 6 lần mỗi ngày, ai cũng biết mọi phần code. Nỗi đau thật là trang danh sách sản phẩm
            chậm lúc sale (p99 2,1 giây) vì thiếu index và cache.
          </p>
          <p>
            Microservices không chữa được chuyện đó: một trang chậm sẽ vẫn chậm, chỉ là chậm qua mạng. Ghi nhớ điều này, cuối bài ta quay
            lại.
          </p>
        </>
      ),
      log: big ? log.warn('release train #212 hoãn: test Payments đỏ do thay đổi ở Catalog') : log.warn('GET /products p99 2.1s (sale 11/11)'),
    },
    (s) => {
      s.pkt = null;
      hlMods([]);
      s.tab = big
        ? {
            title: 'Đội 60 người · số liệu 3 tháng',
            head: ['Chỉ số', 'Giá trị'],
            rows: [
              ['Build + test toàn bộ', '42 phút'],
              ['Tần suất deploy', '1 lần/tuần (release train)'],
              ['Release bị hoãn vì module khác', '23%'],
              ['PR chờ merge', '2,5 ngày'],
              ['Squad cùng sửa 1 repo', '8'],
            ],
            hl: [1, 2],
            tone: 'danger',
          }
        : {
            title: 'Đội 5 người · số liệu 3 tháng',
            head: ['Chỉ số', 'Giá trị'],
            rows: [
              ['Build + test toàn bộ', '7 phút'],
              ['Tần suất deploy', '6 lần/ngày'],
              ['Release bị hoãn vì module khác', '2%'],
              ['PR chờ merge', '2 giờ'],
              ['Nỗi đau thật', 'GET /products p99 2,1 s lúc sale'],
            ],
            hl: [4],
            tone: 'ok',
          };
      s.status = big ? 'Đau vì tổ chức: 8 squad chờ nhau' : 'Đau vì một trang chậm, không vì kiến trúc';
      s.tone = big ? 'danger' : 'ok';
    },
  );

  r.step(
    {
      title: 'JOIN chéo module ở khắp nơi',
      note: (
        <>
          <p>
            pg_stat_statements cho thấy các câu SQL nóng nhất chạm bảng của nhiều module cùng lúc. “Đơn của tôi” JOIN 5 bảng của 4 module,
            2,1 triệu lần mỗi ngày. “Tạo đơn” trừ <code>stock</code>, ghi <code>orders</code>, cập nhật <code>users</code> trong{' '}
            <b>một transaction</b>.
          </p>
          <p>
            Mỗi JOIN như vậy là một sợi dây phải cắt khi tách. Để ý dòng 8: JOIN <code>prices</code> lấy giá <i>hiện tại</i>, nên đơn đặt
            năm ngoái hiện giá hôm nay. Monolith che giấu những lỗi mô hình như thế; tách service buộc bạn phải trả lời “giá trên đơn là
            của ai?”.
          </p>
        </>
      ),
      code: 'monolith.sql:5-9',
      log: log.app('pg_stat_statements: top query calls=2.1M/day tables=5'),
    },
    (s) => {
      hlTables(['orders', 'users', 'products', 'prices', 'shipments']);
      s.tab = {
        title: 'Câu SQL nóng chạm bảng của nhiều module',
        head: ['Câu SQL', 'Bảng', 'Module', 'Lần/ngày'],
        rows: [
          ['Trang sản phẩm', 'products, prices, stock', '1', '9,8 triệu'],
          ['Đơn của tôi', 'orders, users, products, prices, shipments', '4', '2,1 triệu'],
          ['Theo dõi giao hàng', 'shipments, orders, users', '3', '600 nghìn'],
          ['Tạo đơn (1 transaction)', 'stock, orders, users', '3', '300 nghìn'],
          ['Báo cáo doanh thu', 'orders, payments, products', '3', '40'],
        ],
        hl: [1, 3],
        tone: 'kernel',
      };
      s.status = 'Dữ liệu dính nhau qua JOIN và transaction';
      s.tone = 'kernel';
    },
  );

  r.step(
    {
      title: 'Đo kết dính dữ liệu: ai GHI bảng nào',
      note: (
        <>
          <p>
            Đọc chéo còn chữa được bằng API hoặc bản sao; <b>ghi chéo</b> mới là thứ khó cắt. Mỗi module kết nối DB với{' '}
            <code>application_name</code> riêng, bật <code>log_statement = 'mod'</code> 7 ngày rồi đếm.
          </p>
          <p>
            Kết quả: <code>orders</code> bị 3 module ghi (Payments cập nhật trạng thái đã trả, Shipping cập nhật đã giao), <code>stock</code>{' '}
            bị 3 module ghi, Orders ghi cả <code>users.last_order_at</code>. Ngược lại, <code>products</code> và <code>prices</code> chỉ có
            Catalog ghi. Bảng chỉ một chủ là đường cắt rẻ.
          </p>
        </>
      ),
      code: 'monolith.sql:12-15',
      log: log.app("write_log: orders ← Orders 300k, Payments 290k, Shipping 280k"),
    },
    (s) => {
      hlTables(['orders', 'stock', 'users']);
      s.tab = {
        title: 'Số lần ghi trong 7 ngày (nghìn)',
        head: ['Module', 'products', 'prices', 'stock', 'orders', 'payments', 'users', 'shipments'],
        rows: [
          ['Catalog', '12', '40', '9', '-', '-', '-', '-'],
          ['Orders', '-', '-', '310', '300', '-', '300', '-'],
          ['Payments', '-', '-', '-', '290', '295', '-', '-'],
          ['Users', '-', '-', '-', '-', '-', '45', '-'],
          ['Shipping', '-', '-', '4', '280', '-', '-', '285'],
        ],
        hl: [0],
        tone: 'kernel',
      };
      s.status = 'orders, stock: 3 module cùng ghi · products: 1 chủ';
    },
  );

  r.step(
    {
      title: 'Đo kết dính thay đổi: cái gì luôn đổi cùng nhau',
      note: (
        <>
          <p>
            Thước đo thứ hai lấy từ git: trong 12 tháng, bao nhiêu phần trăm commit chạm module A cũng chạm module B. Orders và Payments đổi
            cùng nhau trong <b>58%</b> commit: tách chúng thành hai service nghĩa là hơn một nửa thay đổi phải sửa hai repo, deploy hai lần
            theo thứ tự.
          </p>
          <p>
            Catalog chỉ đổi cùng module khác dưới 9%. Hai thước đo (ghi chéo, đổi cùng) chỉ cùng một hướng: ranh giới tự nhiên đầu tiên nằm
            quanh Catalog, còn Orders + Payments có thể là <i>một</i> context chứ không phải hai.
          </p>
        </>
      ),
      log: log.app('git log --since=12.months --name-only | co-change: Orders↔Payments 58%'),
    },
    (s) => {
      hlTables([]);
      hlMods(['Orders', 'Payments']);
      s.tab = {
        title: 'Commit chạm cả hai module (git log 12 tháng)',
        head: ['Cặp module', 'Tỉ lệ', 'Đọc thế nào'],
        rows: [
          ['Orders ↔ Payments', '58%', 'gần như một khối'],
          ['Orders ↔ Shipping', '34%', 'dính qua trạng thái đơn'],
          ['Orders ↔ Users', '21%', 'dính qua users.last_order_at'],
          ['Catalog ↔ Orders', '9%', 'lỏng'],
          ['Catalog ↔ các module khác', '≤ 4%', 'ứng viên tách đầu tiên'],
        ],
        hl: [0, 4],
        tone: 'kernel',
      };
      s.status = 'Orders + Payments dính chặt · Catalog lỏng';
    },
  );

  /* ===== B. Chia theo đường nào ===== */
  if (sp === 'layer') {
    r.step(
      {
        title: 'Cách chia 1: mỗi bảng một service',
        note: (
          <>
            <p>
              Đề xuất trông gọn trên giấy: mỗi nhóm bảng thành một “entity service” có CRUD API: orders-svc, users-svc, products-svc,
              prices-svc, stock-svc. Mỗi service một database. Ranh giới vẽ theo <b>dữ liệu</b> (hoặc theo tầng kỹ thuật: web, logic,
              data-access), không theo nghiệp vụ.
            </p>
            <p>
              Vấn đề: logic nghiệp vụ “đặt một đơn” cần cả 5 thứ. Nó sẽ nằm ở đâu? Ở orders-svc, và orders-svc phải gọi 4 service kia.
            </p>
          </>
        ),
        log: log.app('đề xuất: 5 entity service, 5 database'),
      },
      (s) => {
        hlMods([]);
        s.monoDim = true;
        s.monoSub = 'sẽ bị thay bằng 5 entity service';
        s.svcs = SVC_LAYER.map((x) => ({ ...x }));
        s.toSvc = true;
        s.toMono = false;
        s.tab = {
          title: 'Đề xuất: chia theo bảng',
          head: ['Service', 'Bảng', 'Ai gọi nó'],
          rows: [
            ['orders-svc', 'orders', 'gateway'],
            ['users-svc', 'users', 'orders-svc, shipping…'],
            ['products-svc', 'products', 'orders-svc, trang web'],
            ['prices-svc', 'prices', 'products-svc, orders-svc'],
            ['stock-svc', 'stock', 'orders-svc, shipping…'],
          ],
          hl: [],
          tone: 'muted',
        };
        s.status = 'Đề xuất: 5 entity service';
        s.tone = 'muted';
      },
    );
    r.step(
      {
        title: 'POST /orders: 5 lời gọi đồng bộ nối tiếp',
        note: (
          <>
            <p>
              Đặt đơn đi qua cả năm service: orders-svc gọi users-svc (địa chỉ, hạng thành viên), products-svc (thông tin món),
              products-svc gọi prices-svc để ghép giá, prices-svc hỏi stock-svc vì giá xả kho phụ thuộc tồn kho. Một request người dùng
              thành một <b>chuỗi 5 hop đồng bộ</b>, cái sau chờ cái trước.
            </p>
            <p>
              Mỗi hop p50 6 ms: chuỗi p50 ~30 ms so với 12 ms của monolith. Tệ hơn là đuôi: mỗi hop có 1% request chậm quá p99 của nó, nên
              1 − 0,99⁵ ≈ <b>4,9%</b> request chạm ít nhất một hop chậm. p99 cả chuỗi lên ~150 ms.
            </p>
          </>
        ),
        code: 'client:@call',
        log: [log.net('orders→users→products→prices→stock: 5 hops'), log.warn('POST /orders p99 148ms (monolith 35ms)')],
      },
      (s) => {
        s.wires = [0, 1, 2, 3].map((i) => chainWire(i, i + 1, 'danger'));
        s.pkt = { at: svcAt(4), text: 'POST /orders', tone: 'kernel', caption: 'hop 5/5' };
        s.svcs.forEach((x) => (x.hl = true));
        s.tab = {
          title: 'Độ trễ và khả dụng: chuỗi đồng bộ',
          head: ['', 'p50', 'p99', 'Khả dụng', 'Chết / tháng'],
          rows: [
            ['Monolith (gọi hàm)', '12 ms', '35 ms', '99,9%', '43 phút'],
            ['Một hop', '6 ms', '45 ms', '99,9%', '43 phút'],
            ['Chuỗi 5 hop', '~30 ms', '~150 ms', '99,5%', '3,6 giờ'],
          ],
          hl: [2],
          tone: 'danger',
        };
        s.status = 'Một request = 5 hop đồng bộ';
        s.tone = 'danger';
      },
    );
    r.step(
      {
        title: 'Khả dụng nhân lên: 0,999⁵ ≈ 99,5%',
        note: (
          <>
            <p>
              Mỗi service đạt 99,9% (43 phút chết mỗi tháng) là khá tốt. Nhưng đặt đơn cần <b>cả năm</b> cùng sống: 0,999⁵ = 0,995, tức
              khoảng <b>3,6 giờ</b> mỗi tháng không đặt được đơn, gấp 5 lần monolith. Thêm service vào chuỗi đồng bộ thì độ khả dụng chỉ có
              giảm.
            </p>
            <p>
              Và thêm một kiểu hỏng mới: stock-svc chậm (chứ không chết) làm mọi tầng phía trên giữ connection chờ, thread pool cạn dần
              ngược lên tới gateway. Đó là lý do cần timeout, circuit breaker và hạn chế gọi đồng bộ.
            </p>
          </>
        ),
        log: log.warn('availability(POST /orders) = 0.999^5 = 99.50%'),
      },
      (s) => {
        s.pkt = null;
        s.svcs[4].hl = true;
        s.status = '99,9% × 5 service = 99,5%';
      },
    );
    r.step(
      {
        title: 'Một tính năng = 3 service phải deploy cùng lúc',
        note: (
          <>
            <p>
              Tính năng “giá theo vùng”: prices-svc thêm cột vùng, products-svc đổi API trả giá, orders-svc đổi cách tính tổng. 3 PR, 3 đội,
              deploy theo đúng thứ tự, và nếu một cái rollback thì hai cái kia phải rollback theo.
            </p>
            <p>
              Đây là <b>distributed monolith</b>: mọi chi phí của hệ phân tán (mạng, timeout, nhiều pipeline) mà không có lợi ích nào (deploy
              độc lập). Nguyên nhân: ranh giới cắt ngang một khái niệm nghiệp vụ (“giá của món hàng trong đơn”) thay vì bao quanh nó.
            </p>
          </>
        ),
        log: log.warn('feature region-pricing: 3 PR · 3 repo · deploy lockstep'),
      },
      (s) => {
        s.svcs.forEach((x, i) => (x.hl = i === 0 || i === 2 || i === 3));
        s.tab = {
          title: 'Tính năng “giá theo vùng” cần sửa gì?',
          head: ['', 'Chia theo bảng', 'Chia theo context'],
          rows: [
            ['Service phải sửa', 'prices, products, orders', 'Catalog'],
            ['Deploy', '3 service, đúng thứ tự', '1 service'],
            ['Đội tham gia', '3', '1'],
            ['Tương thích', 'khoá phiên bản API 3 bên', 'thêm trường vào event'],
          ],
          hl: [0, 1],
          tone: 'danger',
        };
        s.status = 'Distributed monolith: phân tán nhưng vẫn deploy đồng loạt';
      },
    );
  } else {
    r.step(
      {
        title: 'Cách chia 2: theo bounded context',
        note: (
          <>
            <p>
              Bounded context (DDD) là vùng mà một từ có <b>một</b> nghĩa. “Sản phẩm” ở Catalog là mô tả, ảnh, giá niêm yết; ở Ordering là
              tên và giá <i>lúc mua</i> (một bản chụp, không bao giờ đổi); ở Shipping là cân nặng và kích thước kiện. Ba mô hình khác nhau,
              không phải một bảng dùng chung.
            </p>
            <p>
              Năm context: Catalog, Ordering, Payments, Identity, Shipping. Dữ liệu chia theo ai là chủ nghiệp vụ của nó; context khác nhận
              bản sao qua event hoặc hỏi qua API.
            </p>
          </>
        ),
        code: 'monolith.sql:7-8',
        log: log.app('đề xuất: 5 bounded context, mỗi context 1 database'),
      },
      (s) => {
        hlMods([]);
        s.monoDim = true;
        s.monoSub = 'đích đến: 5 bounded context';
        s.svcs = SVC_CTX.map((x) => ({ ...x }));
        s.toSvc = true;
        s.toMono = false;
        s.tab = {
          title: 'Một từ “sản phẩm”, nhiều nghĩa',
          head: ['Context', 'Sở hữu', '“Sản phẩm” nghĩa là'],
          rows: [
            ['Catalog', 'products, prices, stock', 'mô tả, ảnh, giá niêm yết'],
            ['Ordering', 'orders', 'tên + giá lúc mua (bản chụp)'],
            ['Payments', 'payments', 'chỉ là số tiền của đơn'],
            ['Identity', 'users', 'không quan tâm'],
            ['Shipping', 'shipments', 'cân nặng, kích thước kiện'],
          ],
          hl: [1],
          tone: 'app',
        };
        s.status = 'Đề xuất: 5 bounded context';
        s.tone = 'app';
      },
    );
    r.step(
      {
        title: 'Chọn ai tách trước: Catalog',
        note: (
          <>
            <p>
              Tiêu chí: ít module khác ghi vào dữ liệu của nó, ít đổi cùng module khác, và tách ra có lợi rõ. Catalog thắng cả ba:{' '}
              <code>products</code>, <code>prices</code> chỉ Catalog ghi; đổi cùng nhau ≤ 9%; chiếm 78% traffic (đọc) nên tách ra là scale
              và cache riêng được.
            </p>
            <p>
              Lưu ý <code>stock</code>: 3 module cùng ghi nên <b>chưa</b> mang theo đợt đầu. Payments thì ngược lại: dính Orders 58% và đụng
              tiền, để sau cùng, có khi tách cùng Ordering như một khối.
            </p>
          </>
        ),
        code: 'monolith.sql:12-15',
        log: log.ok('extract #1: Catalog (products, prices) · stock để sau'),
      },
      (s) => {
        s.svcs[0].hl = true;
        s.tab = {
          title: 'Chấm điểm thứ tự tách',
          head: ['Context', 'Module khác ghi vào', 'Đổi cùng', 'Traffic', 'Rủi ro'],
          rows: [
            ['Catalog', 'không (trừ stock)', '≤ 9%', '78% đọc', 'thấp'],
            ['Identity', 'Orders ghi users', '21%', '6%', 'cao (auth)'],
            ['Shipping', 'ghi orders.status', '34%', '4%', 'vừa'],
            ['Payments', 'ghi orders.status', '58%', '3%', 'cao (tiền)'],
            ['Ordering', 'Payments, Shipping', '58%', '9%', 'cao'],
          ],
          hl: [0],
          tone: 'ok',
        };
        s.status = 'Tách trước: Catalog · sau cùng: Ordering + Payments';
        s.tone = 'ok';
      },
    );
    r.step(
      {
        title: 'POST /orders sau khi chia đúng: 2 hop',
        note: (
          <>
            <p>
              Ordering không hỏi Catalog lúc đặt đơn: nó giữ bản sao giá (read model) được cập nhật qua event <code>PriceChanged</code>, và
              lưu tên + giá vào đơn như một bản chụp. Lời gọi đồng bộ duy nhất là Payments (cần biết thẻ có trừ được không). Shipping nhận
              event <code>OrderPaid</code>, không nằm trên đường đi của request.
            </p>
            <p>
              Khả dụng 0,999² ≈ <b>99,8%</b> (86 phút/tháng), p99 ~70 ms. Vẫn kém monolith một chút: phân tán luôn có giá, chia đúng chỉ giữ
              cho cái giá đó nhỏ.
            </p>
          </>
        ),
        code: 'client:@sig',
        log: [log.net('Ordering → Payments (sync) · Shipping ← OrderPaid (async)'), log.ok('POST /orders p99 70ms')],
      },
      (s) => {
        s.svcs[0].hl = false;
        s.svcs[1].hl = true;
        s.svcs[2].hl = true;
        s.wires = [chainWire(1, 2, 'kernel'), chainWire(1, 4, 'hw', true), chainWire(0, 1, 'app', true)];
        s.pkt = { at: svcAt(2), text: 'POST /orders', tone: 'kernel', caption: 'hop 2/2' };
        s.tab = {
          title: 'Độ trễ và khả dụng',
          head: ['', 'p50', 'p99', 'Khả dụng', 'Chết / tháng'],
          rows: [
            ['Monolith (gọi hàm)', '12 ms', '35 ms', '99,9%', '43 phút'],
            ['Ordering → Payments', '~14 ms', '~70 ms', '99,8%', '86 phút'],
            ['(so: chuỗi 5 hop)', '~30 ms', '~150 ms', '99,5%', '3,6 giờ'],
          ],
          hl: [1],
          tone: 'app',
        };
        s.status = 'Đồng bộ chỉ nơi bắt buộc, còn lại là event';
      },
    );
    r.step(
      {
        title: 'Ranh giới đúng: một thay đổi nằm gọn trong một service',
        note: (
          <>
            <p>
              Tính năng “giá theo vùng” giờ chỉ chạm Catalog. Event <code>PriceChanged</code> thêm trường <code>region</code> (thay đổi
              cộng thêm, consumer cũ bỏ qua trường lạ), nên Ordering không cần deploy cùng lúc. Một đội, một PR, một lần deploy.
            </p>
            <p>
              Đây là phép thử cho mọi ranh giới: lấy 20 tính năng gần nhất, đếm mỗi cái sẽ phải sửa mấy service. Nếu đa số chạm 2–3 service
              thì ranh giới sai, bất kể sơ đồ đẹp tới đâu.
            </p>
          </>
        ),
        log: log.ok('feature region-pricing: 1 PR · Catalog only'),
      },
      (s) => {
        s.pkt = null;
        s.wires = [];
        s.svcs.forEach((x, i) => (x.hl = i === 0));
        s.tab = {
          title: 'Tính năng “giá theo vùng” cần sửa gì?',
          head: ['', 'Chia theo bảng', 'Chia theo context'],
          rows: [
            ['Service phải sửa', 'prices, products, orders', 'Catalog'],
            ['Deploy', '3 service, đúng thứ tự', '1 service'],
            ['Đội tham gia', '3', '1'],
            ['Tương thích', 'khoá phiên bản API 3 bên', 'thêm trường vào event'],
          ],
          hl: [0, 1],
          tone: 'ok',
        };
        s.status = 'Một tính năng → một service';
      },
    );
  }

  /* ===== C. Làm thế nào ===== */
  const resetDiagram = () => {
    s.monoDim = false;
    s.monoSub = '1 repo · 1 lần deploy · 480k dòng';
    s.wires = [];
    s.pkt = null;
    s.toMono = true;
    s.toSvc = false;
    s.tab = null;
  };
  const baseSvcs = sp === 'layer' ? SVC_LAYER : SVC_CTX;
  const ganttBig = (now: number): Gantt => ({
    title: 'Big-bang rewrite (tháng)',
    max: 20,
    now,
    rows: [
      { label: 'Kế hoạch viết lại', from: 0, to: 9, tone: 'muted' },
      { label: 'Thực tế viết lại', from: 0, to: Math.min(now, 18), tone: 'danger' },
      { label: 'Vá monolith song song', from: 0, to: now, tone: 'app' },
      { label: 'Tính năng mới cho khách', from: 0, to: 0.15, tone: 'ok' },
      { label: 'Đêm cutover', from: 14, to: now >= 14 ? 14.4 : 14, tone: 'danger' },
    ],
  });
  const ganttStr = (now: number): Gantt => ({
    title: 'Strangler fig (tháng)',
    max: 20,
    now,
    rows: [
      { label: 'Proxy trước monolith', from: 0, to: Math.min(now, 1), tone: 'net' },
      { label: `${first} + CDC + shadow`, from: 1, to: Math.max(1, Math.min(now, 3)), tone: 'app' },
      { label: 'Chuyển route 5 → 100%', from: 3, to: Math.max(3, Math.min(now, 4)), tone: 'app' },
      { label: 'Đổi chủ ghi, tách DB', from: 4, to: Math.max(4, Math.min(now, 6)), tone: 'kernel' },
      { label: 'Tính năng mới cho khách', from: 0, to: now, tone: 'ok' },
    ],
  });

  if (ap === 'bigbang') {
    resetDiagram();
    r.step(
      {
        title: 'Big-bang: viết lại toàn bộ, đóng băng tính năng',
        note: (
          <>
            <p>
              Kế hoạch: một đội viết hệ mới từ đầu ({sp === 'layer' ? '5 entity service' : '5 context'}), kế hoạch 9 tháng, trong lúc đó
              monolith chỉ nhận sửa lỗi, không nhận tính năng mới. Ngày X chuyển toàn bộ traffic và dữ liệu sang hệ mới.
            </p>
            <p>
              Nghe sạch sẽ, nhưng nó đặt cược mọi thứ vào một điểm cuối: chưa tới ngày X thì không ai biết hệ mới có chịu được traffic thật,
              dữ liệu thật hay không, và doanh nghiệp không nhận được giá trị nào trong suốt thời gian đó.
            </p>
          </>
        ),
        log: log.app('project rewrite: start · feature freeze on monolith'),
      },
      (s) => {
        s.svcs = baseSvcs.map((x) => ({ ...x, db: 'đang viết 0%' }));
        s.gantt = ganttBig(0.3);
        s.status = 'Viết lại từ đầu · monolith đóng băng';
        s.tone = 'muted';
      },
    );
    r.step(
      {
        title: 'Tháng 9: mới xong 60%',
        note: (
          <>
            <p>
              Hết hạn kế hoạch, hệ mới mới phủ 60% tính năng. Đội phát hiện hơn 140 hành vi không ai ghi lại: làm tròn tiền theo từng dòng,
              mã giảm giá cộng dồn kiểu cũ, phí ship đặc biệt cho đảo. Muốn tương thích thì phải đọc lại code cũ, tức là viết lại cả lỗi.
            </p>
            <p>
              Monolith vẫn chạy và vẫn phải vá: mỗi bản vá phải làm hai lần. Kinh doanh hỏi về tính năng mới; câu trả lời vẫn là “sau
              rewrite”. Đây là lý do Joel Spolsky gọi viết lại từ đầu là sai lầm chiến lược tệ nhất.
            </p>
          </>
        ),
        log: log.warn('rewrite parity 60% · 143 undocumented behaviours · deadline +6 months'),
      },
      (s) => {
        s.svcs = baseSvcs.map((x, i) => ({ ...x, db: `đang viết ${[80, 60, 55, 40, 65][i]}%` }));
        s.gantt = ganttBig(9);
        s.status = 'Trễ 6 tháng · mọi bản vá làm hai lần';
        s.tone = 'danger';
      },
    );
    r.step(
      {
        title: 'Tháng 14, đêm cutover: chuyển 2 TB trong 6 giờ',
        note: (
          <>
            <p>
              Cửa sổ bảo trì 00:00–06:00. Copy 2 TB ở ~150 MB/s mất ~3,7 giờ, dựng lại index thêm 2 giờ: đã sát giới hạn. 03:10 đối soát
              thấy 0,4% đơn lệch tổng tiền (quy tắc làm tròn cũ). 04:30 quyết định quay về, và 40 phút đơn ghi vào hệ mới phải nhập tay lại
              vào hệ cũ.
            </p>
            <p>
              Big-bang biến rủi ro của 14 tháng thành rủi ro của một đêm, không có đường lui từng phần: hoặc tất cả, hoặc không gì cả.
            </p>
          </>
        ),
        log: [log.os('pg_dump | pg_restore: 2.0TB in 3h41m'), log.warn('03:10 reconcile: 0.4% orders total mismatch'), log.warn('04:30 ABORT cutover → DNS back to monolith')],
      },
      (s) => {
        s.svcs = baseSvcs.map((x) => ({ ...x, db: 'cutover' }));
        s.proxyTitle = 'DNS / load balancer';
        s.proxyTxt = '00:00 → hệ mới · 04:30 → quay về monolith';
        s.toSvc = true;
        s.toMono = true;
        s.gantt = ganttBig(14);
        s.status = 'Cutover thất bại lúc 04:30, quay về hệ cũ';
      },
    );
    r.step(
      {
        title: 'Tháng 18: cutover lần 2, và cái giá thật',
        note: (
          <>
            <p>
              Lần thứ hai thành công, sau 18 tháng thay vì 9. Trong 18 tháng đó khách hàng gần như không có tính năng mới,{' '}
              {big ? '60 người' : 'cả đội 5 người'} chia đôi sức giữa hai hệ thống.{' '}
              {sp === 'layer'
                ? 'Tệ hơn, hệ mới được chia theo bảng, nên ngày đầu chạy thật đã lộ ra chuỗi 5 hop và deploy đồng loạt: phải sửa kiến trúc ngay sau khi vừa viết xong.'
                : 'Ranh giới theo context là đúng, nhưng cách làm big-bang đã khiến nó đắt gấp đôi.'}
            </p>
            <p>
              Cách khác: giữ monolith chạy và bóc dần từng phần, mỗi phần lên production ngay, có đường lui riêng. Đó là strangler fig (đổi
              Input “cách làm” để xem).
            </p>
          </>
        ),
        log: log.ok('cutover #2 OK · 18 tháng · 0 tính năng mới cho khách'),
      },
      (s) => {
        s.svcs = baseSvcs.map((x) => ({ ...x, dashed: false, db: x.db }));
        s.proxyTxt = 'mọi request → hệ mới';
        s.toMono = false;
        s.monoDim = true;
        s.monoSub = 'đã tắt sau cutover';
        s.gantt = { ...ganttBig(18), rows: [...ganttBig(18).rows, { label: 'Cutover lần 2', from: 18, to: 18.4, tone: 'ok' as Tone }].slice(1) };
        s.status = '18 tháng, rủi ro dồn vào hai đêm cutover';
        s.tone = 'kernel';
      },
    );
  } else {
    resetDiagram();
    const fSvc: Svc = sp === 'context' ? { ...SVC_CTX[0], dashed: true } : { ...SVC_LAYER[2], dashed: true };
    r.step(
      {
        title: 'Strangler fig: đặt proxy trước monolith',
        note: (
          <>
            <p>
              Cây sung bóp cổ (strangler fig) mọc quanh cây chủ, tới khi cây chủ mục đi thì nó đứng vững một mình. Bước đầu tiên không viết
              service nào cả: đặt một proxy (nginx, Envoy, API gateway) trước monolith. 100% route vẫn về monolith, người dùng không thấy gì
              khác.
            </p>
            <p>
              Proxy là “công tắc” cho mọi bước sau: chuyển một route sang service mới, chia phần trăm, và chuyển ngược lại trong vài giây nếu
              hỏng. Không có điểm chèn này thì không có migration từng phần.
            </p>
          </>
        ),
        code: 'strangler.conf:1-2,9-14',
        log: log.net('nginx: location / → monolith (100%)'),
      },
      (s) => {
        s.nginx = true;
        s.proxyTitle = 'Proxy nginx (strangler fig)';
        s.proxyTxt = 'mọi route → monolith';
        s.gantt = ganttStr(1);
        s.status = 'Proxy đã đứng trước monolith · chưa đổi gì';
        s.tone = 'net';
      },
    );
    r.step(
      {
        title: `Dựng ${first}, đồng bộ dữ liệu bằng CDC`,
        note:
          sp === 'context' ? (
            <>
              <p>
                Catalog service có database riêng. Monolith vẫn là chủ ghi, nên dữ liệu chảy một chiều: <b>CDC</b> (Debezium đọc WAL của
                PostgreSQL) đẩy mọi thay đổi của <code>products</code>, <code>prices</code> sang <code>catalog_db</code>, trễ dưới 1 giây.
                Không ghi kép từ code: ghi kép không có transaction chung nên sớm muộn sẽ lệch.
              </p>
              <p>
                Trước khi nhận traffic thật, chạy <b>shadow read</b>: proxy nhân bản 1% request đọc sang Catalog, so kết quả với monolith.
                Tuần đầu lệch 0,02% (định dạng số thập phân), sửa xong mới đi tiếp.
              </p>
            </>
          ) : (
            <>
              <p>
                products-svc có database riêng, CDC (Debezium đọc WAL) đẩy bảng <code>products</code> sang. Nhưng trang sản phẩm cần cả giá
                và tồn kho, mà <code>prices</code>, <code>stock</code> vẫn ở monolith. Vậy là products-svc phải <b>gọi ngược lại</b>{' '}
                monolith: <code>/internal/prices</code>, <code>/internal/stock</code>.
              </p>
              <p>
                Phụ thuộc vòng: monolith gọi products-svc, products-svc gọi monolith. Monolith chậm thì products-svc chậm theo, và không ai
                deploy độc lập được. Ranh giới theo bảng bắt đầu lộ ra ngay từ service đầu tiên.
              </p>
            </>
          ),
        code: 'strangler.conf:3',
        log: [log.os('debezium: snapshot products,prices → catalog_db (4.1M rows)'), log.ok('CDC lag p99 640ms')],
      },
      (s) => {
        s.svcs = [{ ...fSvc }];
        s.tables.forEach((t) => (t.hl = t.name === 'products' || (sp === 'context' && t.name === 'prices')));
        s.wires = sp === 'context' ? [CDC] : [CDC, CALLBACK];
        s.gantt = ganttStr(3);
        s.status = sp === 'context' ? 'Catalog đọc bản sao qua CDC · shadow read 1%' : 'products-svc phải gọi ngược monolith';
        s.tone = sp === 'context' ? 'app' : 'danger';
      },
    );
    r.step(
      {
        title: 'Chuyển dần route /catalog: 5% → 25% → 100%',
        note: (
          <>
            <p>
              <code>split_clients</code> băm theo phiên nên cùng một người luôn tới cùng một đích. Mỗi nấc giữ 1–2 ngày, so p99 và error
              rate của hai đích. Ở 25%, {first} trả p99 {sp === 'context' ? '18 ms (monolith 140 ms, nhờ cache riêng)' : '90 ms (vì gọi ngược monolith lấy giá, tồn kho)'}.
            </p>
            <p>
              Có sự cố thì sửa một dòng cấu hình, <code>nginx -s reload</code>, traffic về monolith trong vài giây. Mỗi bước nhỏ, đảo ngược
              được, lên production ngay: đây là khác biệt cốt lõi với big-bang.
            </p>
          </>
        ),
        code: 'strangler.conf:5-8,11',
        log: [log.net('split_clients catalog_svc 5% → 25% → 100%'), sp === 'context' ? log.ok('GET /catalog p99 18ms') : log.warn('GET /catalog p99 90ms (2 internal calls)')],
      },
      (s) => {
        s.tables.forEach((t) => (t.hl = false));
        s.svcs[0].dashed = false;
        s.toSvc = true;
        s.proxyTxt = '/catalog → ' + first + ' 100% · còn lại → monolith';
        s.pkt = { at: svcAt(0), text: 'GET /catalog/42', tone: 'app' };
        s.tab = {
          title: 'Bảng định tuyến trên proxy',
          head: ['Route', 'Đích', 'Tỉ lệ', 'Ghi chú'],
          rows: [
            ['/catalog/*', first, '5% → 25% → 100%', 'đọc, chia theo phiên'],
            ['/admin/products', 'monolith', '100%', 'ghi: chưa chuyển'],
            ['/*', 'monolith', '100%', 'mọi thứ khác'],
          ],
          hl: [0],
          tone: 'net',
        };
        s.gantt = null;
        s.status = '/catalog đọc từ ' + first + ' · ghi vẫn ở monolith';
        s.tone = sp === 'context' ? 'ok' : 'kernel';
      },
    );
    r.step(
      {
        title: `Đổi chủ ghi: ${first} thành nguồn sự thật`,
        note:
          sp === 'context' ? (
            <>
              <p>
                Bước khó nhất: chuyển <code>/admin/products</code> sang Catalog. Từ giây đó Catalog là nơi ghi duy nhất, chiều đồng bộ đảo
                lại: Catalog phát event <code>ProductChanged</code>/<code>PriceChanged</code> (qua outbox), monolith giữ bảng cũ như một bản
                sao chỉ đọc cho các câu JOIN chưa kịp sửa.
              </p>
              <p>
                Thứ tự an toàn: tạm khoá sửa sản phẩm 2 phút, đợi CDC bắt kịp (lag = 0), tắt CDC, bật event ngược, mở lại. Mất ghi trong 2
                phút ở trang admin rẻ hơn nhiều so với hai nơi cùng là chủ.
              </p>
            </>
          ) : (
            <>
              <p>
                Chuyển sửa sản phẩm sang products-svc, nhưng sửa <i>giá</i> vẫn ở monolith (prices chưa tách). Nhân viên sửa một món hàng
                giờ đi qua hai hệ thống, hai transaction không chung nhau: tên đã đổi, giá chưa đổi là chuyện xảy ra hằng ngày.
              </p>
              <p>Ranh giới cắt ngang một thao tác nghiệp vụ nên mỗi bước strangler lại đẻ thêm một chỗ phải đồng bộ.</p>
            </>
          ),
        code: 'strangler.conf:12',
        log: sp === 'context' ? [log.app('catalog: write owner · outbox → PriceChanged'), log.ok('monolith.products = read replica (event)')] : log.warn('admin edit product: 2 systems, no shared tx'),
      },
      (s) => {
        s.pkt = { at: svcAt(0), text: 'PUT /admin/products/42', tone: 'app' };
        s.wires = sp === 'context' ? [CDC_BACK] : [CDC, CALLBACK];
        s.tab = {
          title: 'Bảng định tuyến trên proxy',
          head: ['Route', 'Đích', 'Tỉ lệ', 'Ghi chú'],
          rows: [
            ['/catalog/*', first, '100%', 'đọc'],
            ['/admin/products', first, '100%', 'ghi: đã chuyển'],
            ['/*', 'monolith', '100%', 'mọi thứ khác'],
          ],
          hl: [1],
          tone: 'net',
        };
        s.status = sp === 'context' ? 'Catalog là chủ ghi · monolith nhận bản sao qua event' : 'Sửa một món hàng = 2 hệ thống';
        s.tone = sp === 'context' ? 'ok' : 'danger';
      },
    );
    r.step(
      {
        title: sp === 'context' ? 'Tách hẳn DB: xoá products, prices khỏi DB chung' : 'Tách DB: không xoá được bảng products',
        note:
          sp === 'context' ? (
            <>
              <p>
                Sửa nốt các câu JOIN trong monolith (bước sau nói cách), rồi chứng minh không còn ai đọc: <code>seq_scan</code>,{' '}
                <code>idx_scan</code> của hai bảng không tăng trong 2 tuần. <code>REVOKE</code> quyền trước (đảo lại được trong 1 giây nếu
                có job đêm quên chưa sửa), 2 tuần sau mới <code>DROP</code>.
              </p>
              <p>
                Lúc này Catalog mới thật sự độc lập: schema riêng, deploy riêng, scale riêng. Tổng cộng ~6 tháng, nhưng tháng thứ 3 đã có lợi
                ích thật (trang sản phẩm nhanh hơn), và khách vẫn nhận tính năng mới suốt thời gian đó. Context tiếp theo: Shipping.
              </p>
            </>
          ) : (
            <>
              <p>
                <code>pg_stat_user_tables</code> cho thấy <code>products</code> vẫn được đọc 2 triệu lần mỗi ngày: 37 câu JOIN trong
                monolith (Đơn của tôi, báo cáo, tạo đơn) cần nó. Thay hết bằng lời gọi products-svc thì mỗi trang thành hàng chục lời gọi
                mạng. Bảng không xoá được, CDC thành vĩnh viễn.
              </p>
              <p>
                Sáu tháng sau có một service chạy được nhưng không độc lập được: đó là cách distributed monolith hình thành từ từ, không cần
                big-bang.
              </p>
            </>
          ),
        code: 'monolith.sql:17-20',
        log:
          sp === 'context'
            ? [log.os('REVOKE SELECT ON products, prices FROM monolith_app'), log.ok('14 ngày: 0 permission denied · DROP TABLE')]
            : log.warn('products: idx_scan +2.0M/day · 37 queries still JOIN'),
      },
      (s) => {
        s.pkt = null;
        s.tab = null;
        if (sp === 'context') {
          s.wires = [];
          s.tables.forEach((t) => (t.gone = t.name === 'products' || t.name === 'prices'));
          s.mods[0].out = true;
          s.svcs[0].hl = true;
        } else {
          s.tables.forEach((t) => (t.hl = t.name === 'products'));
          s.mods[0].out = true;
        }
        s.gantt = ganttStr(6);
        s.status = sp === 'context' ? 'Catalog độc lập: DB riêng, deploy riêng' : 'products vẫn ở DB chung · CDC vĩnh viễn';
        s.tone = sp === 'context' ? 'ok' : 'danger';
      },
    );
  }

  /* ===== D. Cái giá của gọi mạng ===== */
  const catRow = 0;
  const ordAt: [number, number] = ap === 'bigbang' ? svcAt(1) : modAt(1);
  r.step(
    {
      title: 'Thay JOIN bằng gì?',
      note: (
        <>
          <p>
            Trang “Đơn của tôi” từng là một câu JOIN. Giờ products nằm ở service khác. Cách ngây thơ: lặp từng món, gọi Catalog cho từng
            món: 20 đơn × 3 món = <b>60 lời gọi</b> × 2 ms ≈ 120 ms, cộng đuôi của 60 lần thử vận may.
          </p>
          <p>
            Cách đúng tuỳ dữ liệu: gọi <b>theo lô</b> (<code>GET /products?ids=…</code>, 1 lời gọi); tốt hơn nữa, Ordering lưu{' '}
            <b>bản chụp</b> tên và giá ngay lúc đặt đơn, vốn đúng nghiệp vụ hơn (giá trên đơn là giá lúc mua, sửa luôn lỗi ở dòng 8 câu SQL
            cũ); hoặc giữ một read model cập nhật qua event, chấp nhận trễ vài giây.
          </p>
        </>
      ),
      code: 'client:@batch',
      log: [log.warn('N+1: 60 × GET /products/{id} = 131ms'), log.ok('batch: 1 × GET /products?ids=… = 4ms')],
    },
    (s) => {
      s.pkt = null;
      s.gantt = null;
      s.wires = [];
      s.tab = {
        title: 'Trang “Đơn của tôi” không còn JOIN được',
        head: ['Cách', 'Chi phí', 'Đánh đổi'],
        rows: [
          ['N+1: gọi từng món', '60 lời gọi ≈ 120 ms+', 'đừng làm'],
          ['API composition theo lô', '1 lời gọi ≈ 4 ms', 'phụ thuộc Catalog đang sống'],
          ['Bản chụp lúc đặt đơn', '0 lời gọi', 'đúng nghiệp vụ: giá lúc mua'],
          ['Read model từ event', '0 lời gọi', 'trễ vài giây (eventual)'],
        ],
        hl: [2],
        tone: 'app',
      };
      s.status = 'JOIN → gọi theo lô, bản chụp, hoặc read model';
      s.tone = 'app';
    },
  );

  r.step(
    {
      title: 'Gọi mạng không phải gọi hàm',
      note: (
        <>
          <p>
            <code>catalog.FindByIDs(ids)</code> trong monolith tốn ~50 ns và chỉ có hai kết cục: trả về, hoặc ném exception. Qua mạng nó tốn
            0,5–2 ms, p99 20–50 ms, và có kết cục thứ ba: <b>không biết</b>. Request tới nơi, Catalog xử lý xong, nhưng response mất trên
            đường về.
          </p>
          <p>
            Với đọc thì retry là xong; với ghi (trừ kho, trừ tiền) thì retry có thể làm hai lần, nên mọi API ghi cần idempotency key. Đó là
            loại lỗi monolith không bao giờ có, và đội phải học xử lý nó ở mọi chỗ.
          </p>
        </>
      ),
      code: 'client:@call',
      log: log.warn('POST /stock/reserve: timeout after 300ms · đã trừ kho chưa?'),
    },
    (s) => {
      s.pkt = { at: svcAt(catRow), text: 'GET /products?ids=…', tone: 'app' };
      s.tab = {
        title: 'Gọi hàm và gọi mạng',
        head: ['', 'Gọi hàm (monolith)', 'Gọi mạng (service)'],
        rows: [
          ['Độ trễ', '~50 ns', '0,5–2 ms p50, 20–50 ms p99'],
          ['Lỗi', 'exception rõ ràng', 'timeout, reset, 503, chậm dần'],
          ['Đã chạy chưa?', 'biết chắc', 'không biết: cần idempotency key'],
          ['Giao dịch', '1 transaction DB', 'saga + outbox'],
          ['Debug', '1 stack trace', 'distributed tracing'],
        ],
        hl: [2],
        tone: 'kernel',
      };
      s.status = 'Kết cục thứ ba: không biết đã chạy hay chưa';
      s.tone = 'kernel';
    },
  );

  r.step(
    {
      title: 'Catalog chậm: timeout 300 ms rồi dùng bản chụp',
      note: (
        <>
          <p>
            Một đợt GC dài làm Catalog trả lời sau 4 giây. Không có timeout, mỗi request của Ordering giữ một connection và một goroutine/
            thread suốt 4 giây; ở 300 request/giây là 1.200 request treo cùng lúc, pool cạn, Ordering sập theo Catalog.
          </p>
          <p>
            Client đặt ngân sách <b>300 ms</b> (gấp ~6 lần p99 bình thường của Catalog), quá hạn thì dùng bản chụp cục bộ cho trang lịch sử
            đơn và đếm metric <code>catalog_degraded</code>. Với đường đi cần giá chính xác (thanh toán) thì không fallback mà fail nhanh.
            Thêm circuit breaker để khỏi tốn 300 ms cho mỗi request khi Catalog đã chết hẳn.
          </p>
        </>
      ),
      code: 'client:@timeout,@fallback',
      log: [log.warn('catalog GET /products 4012ms (GC pause)'), log.app('ordering: timeout 300ms → snapshot · catalog_degraded +1')],
    },
    (s) => {
      s.pkt = { at: ordAt, text: 'timeout 300 ms', tone: 'danger', caption: 'dùng bản chụp' };
      if (s.svcs[0]) s.svcs[0].hl = true;
      s.tab = null;
      s.status = 'Lỗi một phần: Catalog chậm, Ordering vẫn sống';
      s.tone = 'danger';
    },
  );

  r.step(
    {
      title: 'Anti-corruption layer: đừng để mô hình của Catalog lọt vào',
      note: (
        <>
          <p>
            Catalog trả về <code>title</code>, <code>price.minorUnits</code>, và sắp đổi tên trường cho đa ngôn ngữ. Nếu Ordering dùng thẳng
            DTO đó khắp nơi, mỗi lần Catalog đổi là Ordering sửa theo: lại khoá chặt vào nhau qua mạng.
          </p>
          <p>
            Lớp dịch (anti-corruption layer) nằm ở <b>một chỗ</b>: client nhận DTO của Catalog, trả về <code>OrderLine</code> theo ngôn ngữ
            của Ordering. Catalog đổi tên trường thì chỉ sửa đúng hàm này. Trong strangler fig, monolith cũng nên nói chuyện với service mới
            qua một lớp như vậy.
          </p>
        </>
      ),
      code: 'client:@acl',
      log: log.app('ACL: CatalogProductDto{title,price.minorUnits} → OrderLine{name,unitPrice}'),
    },
    (s) => {
      s.pkt = null;
      s.tab = {
        title: 'Hai mô hình, một lớp dịch',
        head: ['Catalog trả về (DTO)', 'Ordering dùng (OrderLine)'],
        rows: [
          ['sku', 'sku'],
          ['title (sắp thành title.vi, title.en)', 'name'],
          ['price.minorUnits, price.currency', 'unitPrice (VND)'],
          ['images[], description, specs…', '(bỏ qua)'],
        ],
        hl: [1],
        tone: 'app',
      };
      s.status = 'Mô hình của Catalog dừng lại ở client';
      s.tone = 'app';
    },
  );

  r.step(
    {
      title: 'Giao dịch xuyên service: outbox + saga',
      note: (
        <>
          <p>
            Trong monolith, “tạo đơn” trừ kho, ghi đơn, trừ tiền trong một transaction: lỗi ở đâu thì ROLLBACK tất cả. Khi Ordering, Payments
            và kho ở ba database, không còn transaction chung (2PC qua HTTP gần như không ai dùng ở đây).
          </p>
          <p>
            Thay bằng <b>saga</b>: mỗi bước là một transaction cục bộ, bước sau lỗi thì chạy bước bù (hoàn tiền, trả kho). Mỗi bước ghi
            trạng thái và event trong cùng transaction cục bộ bằng <b>outbox</b> để không mất event. Đây là lý do Orders + Payments (dính
            58%) nên tách sau cùng hoặc tách chung: mỗi ranh giới đặt sai là một saga phải viết. Xem bài{' '}
            <a href="#/lesson/saga">Saga</a> và <a href="#/lesson/transactional-outbox">Transactional outbox</a>.
          </p>
        </>
      ),
      log: [log.app('saga order#88121: reserve_stock ✓ → charge ✗ → release_stock (compensate)'), log.ok('outbox: OrderCancelled published')],
    },
    (s) => {
      s.tab = {
        title: '“Tạo đơn” trước và sau khi tách',
        head: ['', 'Monolith', 'Sau khi tách'],
        rows: [
          ['Đảm bảo', '1 transaction ACID', 'saga: bước + bước bù'],
          ['Lỗi giữa chừng', 'ROLLBACK', 'chạy bù: hoàn tiền, trả kho'],
          ['Phát event', 'không cần', 'outbox trong transaction cục bộ'],
          ['Trạng thái trung gian', 'không ai thấy', 'người dùng có thể thấy “đang xử lý”'],
        ],
        hl: [0],
        tone: 'kernel',
      };
      s.status = 'Không còn ROLLBACK chung: saga + outbox';
      s.tone = 'kernel';
    },
  );

  r.step(
    {
      title: 'Cái giá vận hành: mỗi service là một sản phẩm',
      note: (
        <>
          <p>
            Mỗi service cần pipeline, dashboard, SLO, alert, on-call, nâng cấp thư viện, quản lý secret. Debug một request chậm cần
            distributed tracing: header <code>traceparent</code> phải đi qua mọi lời gọi, nếu không trace đứt ở service đầu tiên. Chạy cả hệ
            trên máy dev không còn là một lệnh.
          </p>
          <p>
            Ước lượng thô: vận hành 5 service + broker + CDC tốn cỡ một kỹ sư toàn thời gian{big ? '. Với 60 người là 2%, chấp nhận được' : '. Với 5 người là 20% sức của đội'}.
          </p>
        </>
      ),
      code: 'client:@trace',
      log: log.app('trace 4bf92f35…: gateway 2ms → ordering 9ms → catalog 4ms → payments 31ms'),
    },
    (s) => {
      if (s.svcs[0]) s.svcs[0].hl = false;
      s.tab = {
        title: 'Thứ phải nhân lên theo số service',
        head: ['Hạng mục', 'Monolith', 'Sau khi tách 5 service'],
        rows: [
          ['Pipeline CI/CD', '1', '5 + contract test'],
          ['Hạ tầng dữ liệu', '1 PostgreSQL', '5 DB + Debezium + Kafka'],
          ['Quan sát', '1 dashboard', 'tracing + 5 bộ SLO'],
          ['On-call', '1 rota', 'mỗi đội một rota'],
          ['Chạy trên máy dev', 'make run', 'compose 5 service + 5 DB'],
        ],
        hl: [],
        tone: 'muted',
      };
      s.status = big ? 'Chi phí vận hành ≈ 2% sức đội' : 'Chi phí vận hành ≈ 20% sức đội';
      s.tone = big ? 'muted' : 'danger';
    },
  );

  /* ===== E. Tổ chức và quyết định ===== */
  r.step(
    {
      title: 'Định luật Conway: kiến trúc đi theo tổ chức',
      note: big ? (
        <>
          <p>
            Conway: hệ thống có cấu trúc giống cấu trúc giao tiếp của tổ chức làm ra nó. Nếu 8 squad chia theo tầng (frontend, backend, DBA)
            thì service cũng sẽ chia theo tầng, và mọi tính năng lại cần 3 đội. Vì vậy người ta làm ngược lại (inverse Conway maneuver):
            dựng đội theo context trước, mỗi đội sở hữu trọn một service từ code tới on-call.
          </p>
          <p>Với 60 người: 5 đội context + 1 đội platform lo gateway, CI, tracing, template service. Mỗi đội 6–14 người.</p>
        </>
      ) : (
        <>
          <p>
            Conway: hệ thống có cấu trúc giống cấu trúc giao tiếp của tổ chức làm ra nó. 5 người ngồi cùng bàn, nói chuyện mỗi ngày: cấu
            trúc giao tiếp là <b>một</b> khối. Chia 5 service cho 5 người nghĩa là mỗi người on-call một mình cho một service, nghỉ phép là
            không ai biết service đó.
          </p>
          <p>Ranh giới service có ích khi nó trùng ranh giới giữa các đội cần làm việc độc lập. Một đội thì không có ranh giới nào như vậy.</p>
        </>
      ),
      log: log.app(big ? 'org: 5 stream-aligned teams + 1 platform team' : 'org: 1 team, 5 người, 1 kênh chat'),
    },
    (s) => {
      s.tab = big
        ? {
            title: 'Đội 60 người: đội theo context',
            head: ['Đội', 'Sở hữu', 'Người'],
            rows: [
              ['Catalog', 'Catalog service + catalog_db', '8'],
              ['Ordering & Payments', 'Ordering, Payments (tách sau cùng)', '14'],
              ['Identity', 'Identity', '6'],
              ['Shipping', 'Shipping', '7'],
              ['Platform', 'gateway, CI, tracing, Kafka', '6'],
            ],
            hl: [0],
            tone: 'ok',
          }
        : {
            title: 'Đội 5 người: một khối giao tiếp',
            head: ['Câu hỏi', 'Trả lời'],
            rows: [
              ['Ai on-call cho 5 service?', 'cả 5 người, xoay vòng cả hệ'],
              ['Ai lo CI, tracing, Kafka?', 'không có đội platform'],
              ['Một tính năng chạm mấy repo?', 'thường 2–3, cùng một người sửa'],
              ['Deploy độc lập giúp ai?', 'không ai: vốn đã deploy 6 lần/ngày'],
            ],
            hl: [3],
            tone: 'danger',
          };
      s.status = big ? 'Đội theo context, service theo đội' : 'Một đội = một khối giao tiếp';
      s.tone = big ? 'ok' : 'danger';
    },
  );

  r.step(
    {
      title: big ? 'Kết luận cho đội 60 người: tách tiếp theo context' : 'Kết luận cho đội 5 người: modular monolith',
      note: big ? (
        <>
          <p>
            Có nỗi đau tổ chức thật (8 squad chờ nhau), domain ổn định sau 6 năm, đủ người cho một đội platform: tách là hợp lý.{' '}
            {ap === 'strangler' && sp === 'context'
              ? 'Đi tiếp đúng con đường vừa làm: strangler fig, mỗi lần một context.'
              : 'Nhưng phải đổi cách làm: strangler fig thay big-bang, bounded context thay bảng.'}{' '}
            Thứ tự: Catalog → Shipping → Identity → Ordering + Payments.
          </p>
          <p>Đo thành công bằng thứ đã đo ở bước 2: tần suất deploy mỗi đội, tỉ lệ release bị hoãn, thời gian PR chờ, chứ không bằng số service.</p>
        </>
      ) : (
        <>
          <p>
            Domain còn đổi hằng tháng, nên ranh giới vẽ hôm nay có thể sai sau nửa năm, và sửa ranh giới giữa hai service đắt hơn nhiều so
            với giữa hai package. Lựa chọn: <b>modular monolith</b>, giữ một deploy nhưng ranh giới module được ép bằng công cụ.
          </p>
          <p>
            Cụ thể: mỗi module một package với API công khai rõ (Go <code>internal/</code>, Java module hoặc ArchUnit, .NET project riêng),
            mỗi module một schema PostgreSQL, cấm JOIN chéo schema, giao tiếp qua interface hoặc event nội bộ. Khi nào đội lớn lên và có
            bằng chứng, bóc module ra thành service bằng strangler fig sẽ rẻ vì ranh giới đã sạch.
          </p>
        </>
      ),
      log: big ? log.ok('decision: strangler fig theo bounded context') : log.ok('decision: modular monolith · schema per module · ArchUnit'),
    },
    (s) => {
      s.tab = {
        title: 'Quyết định theo bối cảnh',
        head: ['', 'Đội 5 người', 'Đội 60 người'],
        rows: [
          ['Nỗi đau chính', 'một trang chậm lúc sale', '8 squad chờ nhau deploy'],
          ['Domain', 'còn đổi hằng tháng', 'ổn định sau 6 năm'],
          ['Lựa chọn', 'modular monolith', 'strangler theo context'],
          ['Bước đầu', 'schema riêng mỗi module', 'proxy + tách Catalog'],
        ],
        hl: [2],
        tone: 'ok',
      };
      s.status = big ? 'Đội 60: tách dần theo context' : 'Đội 5: modular monolith, chưa tách';
      s.tone = 'ok';
    },
  );

  const combo =
    ap === 'strangler' && sp === 'context'
      ? 'Strangler fig + bounded context: đường đi chậm mà chắc, mỗi bước có giá trị và có đường lui.'
      : ap === 'bigbang' && sp === 'layer'
        ? 'Big-bang + chia theo bảng: hai sai lầm chồng lên nhau, 18 tháng để có một distributed monolith.'
        : ap === 'bigbang'
          ? 'Big-bang + bounded context: ranh giới đúng, nhưng rủi ro dồn vào đêm cutover.'
          : 'Strangler + chia theo bảng: cách làm từng bước đúng, nhưng ranh giới sai khiến service đầu tiên không bao giờ độc lập được.';
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{combo}</p>
          <ul>
            <li>Đo trước khi tách: nỗi đau thật, ai ghi bảng nào, cái gì luôn đổi cùng nhau.</li>
            <li>Chia theo bounded context, không theo bảng hay tầng; phép thử là một tính năng chạm mấy service.</li>
            <li>Chuỗi gọi đồng bộ nhân rủi ro: 0,999⁵ ≈ 99,5%. Đồng bộ chỉ nơi bắt buộc, còn lại là event và bản chụp.</li>
            <li>Strangler fig: proxy → service mới + CDC → chuyển route dần → đổi chủ ghi → tách DB. Mỗi bước đảo ngược được.</li>
            <li>Gọi mạng cần timeout, fallback, idempotency, tracing, anti-corruption layer; giao dịch chung thành saga + outbox.</li>
            <li>Kiến trúc đi theo tổ chức. Đội nhỏ, domain chưa ổn định: modular monolith.</li>
          </ul>
          <p>
            Thử đổi Inputs: <b>chia theo bảng</b> để thấy distributed monolith, <b>big-bang</b> để thấy đêm cutover, và{' '}
            <b>{big ? 'đội 5 người' : 'đội 60 người'}</b> để thấy kết luận đổi ngược.
          </p>
        </>
      ),
      code: 'client:@sig',
      log: log.ok(`approach=${ap} split=${sp} team=${team}`),
    },
    (s) => {
      s.tab = null;
      s.status = combo.split(':')[0];
      s.tone = ap === 'strangler' && sp === 'context' ? 'ok' : 'danger';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function GanttView({ g }: { g: Gantt }) {
  const x0 = 290;
  const x1 = 920;
  const u = (x1 - x0) / g.max;
  return (
    <>
      <Box x={20} y={276} w={920} h={188} title={g.title} tone="muted" />
      {Array.from({ length: g.max / 2 + 1 }).map((_, i) => (
        <text key={i} x={x0 + i * 2 * u} y={302} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {i * 2}
        </text>
      ))}
      {g.rows.map((row, i) => (
        <g key={i}>
          <Label x={34} y={328 + i * 26} size={14}>
            {row.label}
          </Label>
          <rect
            x={x0 + row.from * u}
            y={316 + i * 26}
            width={Math.max(3, (row.to - row.from) * u)}
            height={16}
            rx={4}
            className={`tone-${row.tone}`}
            style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5, transition: 'width var(--dur)' }}
          />
        </g>
      ))}
      <line x1={x0 + g.now * u} x2={x0 + g.now * u} y1={308} y2={450} style={{ stroke: 'var(--c-danger)', strokeWidth: 2 }} />
    </>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  let tx = 32;
  const tchips = s.tables.map((t) => {
    const w = t.name.length * 6.7 + 12;
    const c = { ...t, x: tx, w };
    tx += w + 6;
    return c;
  });
  return (
    <Stage label="Tách monolith: bounded context và strangler fig">
      <Box x={20} y={20} w={130} h={44} title="Client" tone="app" />
      <Box x={200} y={20} w={740} h={44} title={s.proxyTitle} tone="net" active={s.nginx} />
      <Label x={928} y={47} anchor="end" size={13} tone="muted">
        {s.proxyTxt}
      </Label>
      <Wire from={[150, 42]} to={[198, 42]} tone="net" arrow="end" />
      <Wire from={[280, 64]} to={[280, 82]} tone="net" arrow="end" active={s.toMono} dashed={!s.toMono} />
      {(s.toSvc || s.svcs.length > 0) && <Wire from={[680, 64]} to={[680, 82]} tone="net" arrow="end" active={s.toSvc} dashed={!s.toSvc} />}

      {/* Monolith */}
      <Box x={MONO.x} y={MONO.y} w={MONO.w} h={MONO.h} title="Monolith · 6 năm" sub={s.monoSub} tone="muted" dashed={s.monoDim} />
      {s.mods.map((m, i) => {
        const [cx, cy] = modAt(i);
        return (
          <g key={m.name} className={`tone-${m.tone}`} opacity={m.out ? 0.45 : 1}>
            <rect
              x={cx - 47}
              y={cy - 20}
              width={94}
              height={40}
              rx={8}
              style={{
                fill: 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: m.hl ? 3 : 1.5,
                strokeDasharray: m.out ? '4 3' : undefined,
              }}
            />
            <text x={cx} y={m.out ? cy - 1 : cy + 5} textAnchor="middle" fontSize={14} fontWeight={m.hl ? 700 : 500}>
              {m.name}
            </text>
            {m.out && (
              <text x={cx} y={cy + 13} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
                → service
              </text>
            )}
          </g>
        );
      })}

      {/* Database chung */}
      <Box x={DB.x} y={DB.y} w={DB.w} h={DB.h} title="PostgreSQL chung · 2 TB" tone="hw" dim={s.monoDim} />
      {tchips.map((t) => (
        <g key={t.name} className={`tone-${t.hl ? 'danger' : t.tone}`} opacity={t.gone ? 0.3 : 1}>
          <rect
            x={t.x}
            y={234}
            width={t.w}
            height={22}
            rx={5}
            style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: t.hl ? 2.2 : 1.2, strokeDasharray: t.gone ? '3 3' : undefined }}
          />
          <text x={t.x + t.w / 2} y={249} textAnchor="middle" fontSize={11} className="mono" style={{ textDecoration: t.gone ? 'line-through' : undefined }}>
            {t.name}
          </text>
        </g>
      ))}

      {/* Services */}
      {s.svcs.length === 0 && (
        <Box x={570} y={84} w={370} h={176} title="Service mới" sub="(chưa có)" tone="muted" dashed />
      )}
      {s.svcs.map((v, i) => (
        <g key={v.name}>
          <Box x={570} y={svcY(i)} w={220} h={32} title={v.name} tone={v.tone} dashed={v.dashed} active={v.hl} />
          <Box x={800} y={svcY(i)} w={140} h={32} title={v.db} tone="hw" dashed={v.dashed} />
        </g>
      ))}

      {s.wires.map((w, i) => (
        <Wire key={i} from={w.from} to={w.to} tone={w.tone} dashed={w.dashed} arrow="end" bend={w.bend ?? 0} active />
      ))}

      <Packet
        key="req"
        x={s.pkt ? s.pkt.at[0] : 85}
        y={s.pkt ? s.pkt.at[1] : 42}
        layers={[{ text: s.pkt?.text ?? '·', tone: s.pkt?.tone ?? 'app' }]}
        caption={s.pkt?.caption}
        visible={!!s.pkt}
      />

      {/* Panel dưới */}
      {s.gantt ? (
        <GanttView g={s.gantt} />
      ) : s.tab ? (
        <Html x={20} y={276} w={920} h={188}>
          <MiniTable title={s.tab.title} head={s.tab.head} rows={s.tab.rows} highlight={s.tab.hl} tone={s.tab.tone} />
        </Html>
      ) : null}

      <Box x={20} y={472} w={920} h={48} title={s.status} tone={s.tone} active={s.tone === 'danger'} />
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao (và khi nào) tách monolith</h2>
      <p>
        Microservices không làm code nhanh hơn hay sạch hơn. Thứ nó mua được là <b>độc lập</b>: mỗi đội deploy, scale, chọn công nghệ và chịu
        lỗi riêng. Cái giá là mọi thứ của hệ phân tán: gọi mạng, lỗi một phần, dữ liệu nhất quán dần, nhiều thứ phải vận hành. Chỉ đáng
        tách khi nỗi đau nằm ở chỗ thiếu độc lập: nhiều đội giẫm chân nhau, release train chờ nhau, một phần cần scale khác hẳn phần còn
        lại.
      </p>
      <p>
        Khi <b>không</b> nên tách: đội nhỏ (dưới ~3 đội), domain chưa ổn định, chưa có CI/CD và observability tử tế, hay nỗi đau thật là một
        truy vấn chậm. Lúc đó chọn <b>modular monolith</b>: một deploy, nhưng ranh giới module được ép bằng công cụ và schema riêng.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Đo</b>: ai ghi bảng nào (log theo application_name, pgaudit), cái gì đổi cùng nhau (git log), câu SQL nào chạm nhiều module
          (pg_stat_statements).
        </li>
        <li>
          <b>Vẽ bounded context</b>: vùng mà mỗi từ có một nghĩa; dữ liệu thuộc về context chịu trách nhiệm nghiệp vụ của nó.
        </li>
        <li>
          <b>Chọn context tách đầu tiên</b>: ít bị ghi chéo, ít đổi cùng, lợi ích rõ (thường là phần đọc nhiều như Catalog).
        </li>
        <li>
          <b>Strangler fig</b>: proxy trước monolith → service mới đọc bản sao qua CDC, shadow read → chuyển route dần theo % → đổi chủ ghi
          (đồng bộ đảo chiều) → chứng minh không ai đọc bảng cũ → REVOKE → DROP.
        </li>
        <li>
          <b>Cắt dây</b>: JOIN thành gọi theo lô, bản chụp hoặc read model; transaction chung thành saga + outbox; mọi lời gọi có timeout,
          fallback, idempotency, tracing.
        </li>
      </ol>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Modular monolith</th>
            <th>Distributed monolith</th>
            <th>Microservices theo context</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Deploy</td>
            <td>1, cả hệ</td>
            <td>Nhiều, nhưng phải đồng loạt</td>
            <td>Độc lập theo đội</td>
          </tr>
          <tr>
            <td>Gọi giữa phần</td>
            <td>Gọi hàm</td>
            <td>Chuỗi HTTP đồng bộ</td>
            <td>Ít đồng bộ, nhiều event</td>
          </tr>
          <tr>
            <td>Dữ liệu</td>
            <td>1 DB, schema riêng mỗi module</td>
            <td>DB riêng nhưng cần JOIN qua mạng</td>
            <td>DB riêng, bản sao theo nhu cầu</td>
          </tr>
          <tr>
            <td>Khả dụng 1 thao tác</td>
            <td>~ của 1 tiến trình</td>
            <td>0,999ⁿ</td>
            <td>Chỉ các hop bắt buộc</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>Đội nhỏ, domain đang đổi</td>
            <td>Không ai</td>
            <td>Nhiều đội, domain ổn định</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>Chia theo bảng hoặc theo tầng</b> (entity service, “data service”): mọi thao tác nghiệp vụ thành chuỗi gọi đồng bộ.
        </li>
        <li>
          <b>Tách service nhưng dùng chung database</b>: deploy độc lập trên giấy, nhưng đổi một cột là vỡ ba service.
        </li>
        <li>
          <b>Ghi kép từ code</b> để đồng bộ trong giai đoạn chuyển: không có transaction chung, sớm muộn lệch. Dùng CDC (bài{' '}
          <a href="#/lesson/cdc">CDC</a>) hoặc outbox.
        </li>
        <li>
          <b>Big-bang rewrite</b>: giá trị bằng 0 cho tới ngày cutover, rủi ro dồn vào một đêm, phải viết lại cả những hành vi không ai ghi
          lại.
        </li>
        <li>
          <b>Gateway thông minh</b>: dồn logic nghiệp vụ vào proxy trong lúc strangler, tạo ra một monolith mới ở rìa (bài{' '}
          <a href="#/lesson/api-gateway">API gateway</a>).
        </li>
        <li>
          <b>Đo thành công bằng số service</b> thay vì tần suất deploy, lead time, tỉ lệ thay đổi gây sự cố.
        </li>
        <li>
          <b>Quên lớp dịch</b>: dùng thẳng DTO của service khác khắp nơi, đổi một trường là sửa năm service.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Cái gì luôn đổi cùng nhau? (đếm cặp thư mục module xuất hiện chung commit)
git log --since=12.months --numstat --date=short --pretty=format:'--%h--%ad--%aN' --no-renames > git.log
java -jar code-maat.jar -l git.log -c git2 -a coupling

# Ai đọc / ghi bảng nào
psql -c "SELECT relname, seq_scan, idx_scan, n_tup_ins, n_tup_upd FROM pg_stat_user_tables ORDER BY relname;"
psql -c "SELECT calls, left(query, 80) FROM pg_stat_statements ORDER BY calls DESC LIMIT 20;"

# Chuyển route dần trên nginx, đảo lại trong vài giây
nginx -t && nginx -s reload

# CDC: Debezium connector cho PostgreSQL (wal_level = logical)
curl -X POST connect:8083/connectors -d @catalog-cdc.json`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/layered-architecture">Kiến trúc phân tầng</a> (ranh giới trong một service),{' '}
        <a href="#/lesson/service-mesh">Service mesh</a> (timeout, retry, mTLS giữa các service),{' '}
        <a href="#/lesson/live-data-migration">Chuyển dữ liệu khi hệ thống đang chạy</a> (backfill, shadow read, chuyển từng nấc).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'monolith-microservices',
  section: 'eng',
  order: 856,
  level: 'Senior',
  title: 'Tách monolith: bounded context & strangler fig',
  short: 'Tách monolith',
  summary:
    'Khi nào nên tách service và tách theo đường nào: xác định bounded context, bóc dần bằng strangler fig, tách database, và cái giá của gọi mạng thay cho gọi hàm.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Ordering gọi Catalog: timeout, gọi theo lô, fallback, anti-corruption layer' },
    { name: 'monolith.sql', lang: 'sql', source: SQL, caption: 'JOIN chéo module, đo kết dính, chứng minh bảng không còn ai đọc' },
    { name: 'strangler.conf', lang: 'text', source: NGINX, caption: 'nginx trước monolith: chuyển dần route' },
  ],
  inputs: [
    {
      key: 'approach',
      label: 'Cách làm',
      type: 'select',
      options: [
        { value: 'strangler', label: 'Strangler fig (bóc dần)' },
        { value: 'bigbang', label: 'Viết lại big-bang' },
      ],
    },
    {
      key: 'split',
      label: 'Cách chia',
      type: 'select',
      options: [
        { value: 'context', label: 'Theo bounded context' },
        { value: 'layer', label: 'Theo bảng / tầng kỹ thuật' },
      ],
    },
    {
      key: 'team',
      label: 'Quy mô đội',
      type: 'select',
      options: [
        { value: '60', label: '60 người (8 squad)' },
        { value: '5', label: '5 người' },
      ],
    },
  ],
  defaults: { approach: 'strangler', split: 'context', team: '60' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Catalog' },
    { tone: 'kernel', label: 'Orders / Ordering' },
    { tone: 'dns', label: 'Payments, CDC' },
    { tone: 'net', label: 'Users / Identity, proxy' },
    { tone: 'hw', label: 'Shipping, database' },
    { tone: 'danger', label: 'Kết dính, lỗi, rủi ro' },
  ],
};

export default lesson;
