import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Day = 'clean' | 'webhook' | 'timeout' | 'fee' | 'double';
type Kind = 'MATCHED' | 'STATUS' | 'MISSING_OURS' | 'MISSING_PSP' | 'AMOUNT' | 'DUP' | 'CARRY';
type At = 'ours' | 'job' | 'psp';

interface Row {
  key: string;
  ours: string;
  psp: string;
  kind: Kind | null;
}

interface S {
  stage: number;
  read: number;
  rows: Row[];
  counts: Partial<Record<Kind, number>> | null;
  amounts: Partial<Record<Kind, number>> | null;
  ledger: string[][];
  pkt: { key: string; at: At; text: string; tone: Tone } | null;
  hl: string[];
  hlRow: number;
  verdict: { text: string; tone: Tone } | null;
  run: number;
}

const KIND: Record<Kind, { label: string; tone: Tone }> = {
  MATCHED: { label: 'khớp', tone: 'ok' },
  STATUS: { label: 'lệch trạng thái', tone: 'danger' },
  MISSING_OURS: { label: 'mình thiếu', tone: 'danger' },
  MISSING_PSP: { label: 'PSP thiếu', tone: 'danger' },
  AMOUNT: { label: 'lệch số tiền', tone: 'kernel' },
  DUP: { label: 'trừ trùng', tone: 'danger' },
  CARRY: { label: 'chờ file mai', tone: 'dns' },
};

const N = 50000;
const AVG = 410000;
const EARLY_29 = 3712; // giao dịch 00:00–07:00 (+07) ngày 29/11
const EARLY_30 = 3948; // giao dịch 00:00–07:00 (+07) ngày 30/11
const BOUNDARY = 12; // tạo trước 24:00, PSP ghi nhận sau 24:00

interface Scenario {
  rows: Row[];
  kind: Kind | null;
  count: number;
  amount: number;
}
const SC: Record<Day, Scenario> = {
  clean: { rows: [{ key: 'ORD-88104', ours: '640k SUCCESS', psp: '5504 · 640k SUCCESS', kind: null }], kind: null, count: 0, amount: 0 },
  timeout: { rows: [{ key: 'ORD-88104', ours: '640k PENDING', psp: '5504 · 640k SUCCESS', kind: null }], kind: 'STATUS', count: 14, amount: 8960000 },
  webhook: { rows: [{ key: 'VA-20291', ours: '—', psp: '5520 · 500k SUCCESS', kind: null }], kind: 'MISSING_OURS', count: 37, amount: 18500000 },
  fee: { rows: [{ key: 'ORD-88104', ours: '2tr phí 22k', psp: '5504 · 2tr phí 52k', kind: null }], kind: 'AMOUNT', count: 1140, amount: 21660000 },
  double: {
    rows: [
      { key: 'ORD-88104', ours: '450k SUCCESS', psp: '5504 · 450k SUCCESS', kind: null },
      { key: 'ORD-88104', ours: '(đã ghép)', psp: '5511 · 450k SUCCESS', kind: null },
    ],
    kind: 'DUP',
    count: 3,
    amount: 1350000,
  },
};
const R4_KIND: Record<Day, Kind[]> = {
  clean: ['MATCHED'],
  timeout: ['STATUS'],
  webhook: ['MISSING_OURS'],
  fee: ['AMOUNT'],
  double: ['MATCHED', 'DUP'],
};

const vnd = (n: number) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.') + 'đ';
const num = (n: number) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/* ---------------- Code ---------------- */

const RECON: CodeFile['variants'] = {
  go: {
    file: 'reconcile.go',
    source: `// Đối soát một ngày: map sổ của mình theo merchant_ref, đọc file PSP từng dòng
func Reconcile(ctx context.Context, day Day, file io.Reader) error {
	ours, err := loadOurs(ctx, day.Start, day.End) // [00:00, 24:00) theo giờ PSP (+07) «load»
	if err != nil { return err }
	r := csv.NewReader(bufio.NewReader(file)) // stream: không nạp cả file vào RAM «stream»
	seen := map[string]bool{}
	for {
		rec, err := r.Read() «stream»
		if err == io.EOF { break }
		if err != nil { return err }
		t := parseRow(rec) // psp_txn_id, merchant_ref, amount, fee, status
		p, ok := ours[t.MerchantRef] «match»
		kind := "MATCHED"
		switch {
		case !ok:                  kind = "MISSING_OURS" // webhook mất? «missing-ours»
		case seen[t.MerchantRef]:  kind = "DUPLICATE"    // khách bị trừ 2 lần «dup»
		case p.Status != t.Status: kind = "STATUS"       // mình PENDING, PSP SUCCESS «status»
		case p.Amount != t.Amount || p.Fee != t.Fee: kind = "AMOUNT" «amount»
		}
		seen[t.MerchantRef] = true
		if err := save(ctx, day, t.PspTxnID, kind); err != nil { return err } // ON CONFLICT DO NOTHING «upsert»
	}
	for ref, p := range ours { // có trong sổ mình, không có trong file «missing-psp»
		if seen[ref] { continue }
		kind := "MISSING_PSP" «missing-psp»
		if p.CreatedAt.After(day.End.Add(-10 * time.Minute)) { kind = "CARRY_OVER" } // sát 24:00: chờ file mai «carry»
		if err := save(ctx, day, ref, kind); err != nil { return err } «missing-psp»
	}
	return nil
}
`,
  },
  node: {
    file: 'reconcile.ts',
    source: `// Đối soát một ngày: map sổ của mình theo merchant_ref, đọc file PSP từng dòng
import { parse } from "csv-parse";
export async function reconcile(day: Day, path: string) {
  const ours = await loadOurs(day.start, day.end); // Map<ref, Payment>, [00:00, 24:00) giờ PSP «load»
  const seen = new Set<string>();
  const rows = fs.createReadStream(path).pipe(parse({ columns: true })); // stream «stream»
  for await (const t of rows) { «stream»
    const p = ours.get(t.merchant_ref); «match»
    let kind = "MATCHED";
    if (!p) kind = "MISSING_OURS";                         // webhook mất? «missing-ours»
    else if (seen.has(t.merchant_ref)) kind = "DUPLICATE"; // khách bị trừ 2 lần «dup»
    else if (p.status !== t.status) kind = "STATUS";       // mình PENDING, PSP SUCCESS «status»
    else if (p.amount !== BigInt(t.amount) || p.fee !== BigInt(t.fee)) kind = "AMOUNT"; «amount»
    seen.add(t.merchant_ref);
    await save(day, t.psp_txn_id, kind); // INSERT … ON CONFLICT DO NOTHING «upsert»
  }
  for (const [ref, p] of ours) { «missing-psp»
    if (seen.has(ref)) continue;
    const nearEnd = p.createdAt.getTime() > day.end.getTime() - 10 * 60_000; // sát 24:00 «carry»
    await save(day, ref, nearEnd ? "CARRY_OVER" : "MISSING_PSP"); «missing-psp»
  }
}
`,
  },
  java: {
    file: 'ReconcileJob.java',
    source: `// Đối soát một ngày: map sổ của mình theo merchant_ref, đọc file PSP từng dòng (Commons CSV)
public void reconcile(Day day, Reader file) throws IOException {
    Map<String, Payment> ours = repo.loadOurs(day.start(), day.end()); // [00:00, 24:00) giờ PSP «load»
    Set<String> seen = new HashSet<>();
    var fmt = CSVFormat.DEFAULT.builder().setHeader().setSkipHeaderRecord(true).build();
    try (CSVParser csv = fmt.parse(file)) { «stream»
        for (CSVRecord rec : csv) { // đọc dần, không nạp cả file «stream»
            PspRow t = PspRow.of(rec);
            Payment p = ours.get(t.merchantRef()); «match»
            String kind = "MATCHED";
            if (p == null) kind = "MISSING_OURS";                        // webhook mất? «missing-ours»
            else if (seen.contains(t.merchantRef())) kind = "DUPLICATE"; // trừ 2 lần «dup»
            else if (!p.status().equals(t.status())) kind = "STATUS";    // PENDING vs SUCCESS «status»
            else if (p.amount() != t.amount() || p.fee() != t.fee()) kind = "AMOUNT"; «amount»
            seen.add(t.merchantRef());
            repo.save(day, t.pspTxnId(), kind); // INSERT … ON CONFLICT DO NOTHING «upsert»
        }
    }
    ours.forEach((ref, p) -> { «missing-psp»
        if (seen.contains(ref)) return;
        boolean nearEnd = p.createdAt().isAfter(day.end().minus(Duration.ofMinutes(10))); // sát 24:00 «carry»
        repo.save(day, ref, nearEnd ? "CARRY_OVER" : "MISSING_PSP"); «missing-psp»
    });
}
`,
  },
  csharp: {
    file: 'ReconcileJob.cs',
    source: `// Đối soát một ngày: map sổ của mình theo merchant_ref, đọc file PSP từng dòng (CsvHelper)
public async Task Reconcile(Day day, TextReader file)
{
    var ours = await repo.LoadOurs(day.Start, day.End); // Dictionary<ref, Payment>, giờ PSP «load»
    var seen = new HashSet<string>();
    using var csv = new CsvReader(file, CultureInfo.InvariantCulture); «stream»
    await foreach (var t in csv.GetRecordsAsync<PspRow>()) // đọc dần từng dòng «stream»
    {
        var found = ours.TryGetValue(t.MerchantRef, out var p); «match»
        var kind = "MATCHED";
        if (!found) kind = "MISSING_OURS";                         // webhook mất? «missing-ours»
        else if (seen.Contains(t.MerchantRef)) kind = "DUPLICATE"; // trừ 2 lần «dup»
        else if (p!.Status != t.Status) kind = "STATUS";           // PENDING vs SUCCESS «status»
        else if (p.Amount != t.Amount || p.Fee != t.Fee) kind = "AMOUNT"; «amount»
        seen.Add(t.MerchantRef);
        await repo.Save(day, t.PspTxnId, kind); // INSERT … ON CONFLICT DO NOTHING «upsert»
    }
    foreach (var (refId, p) in ours.Where(kv => !seen.Contains(kv.Key))) «missing-psp»
    {
        var nearEnd = p.CreatedAt > day.End.AddMinutes(-10); // sát 24:00: chờ file ngày sau «carry»
        await repo.Save(day, refId, nearEnd ? "CARRY_OVER" : "MISSING_PSP"); «missing-psp»
    }
}
`,
  },
  rust: {
    file: 'reconcile.rs',
    source: `// Đối soát một ngày: map sổ của mình theo merchant_ref, đọc file PSP từng dòng (csv + serde)
async fn reconcile(repo: &Repo, day: &Day, file: impl std::io::Read) -> anyhow::Result<()> {
    let ours: HashMap<String, Payment> = repo.load_ours(day.start, day.end).await?; // giờ PSP «load»
    let mut seen = HashSet::new();
    let mut rdr = csv::Reader::from_reader(file); «stream»
    for row in rdr.deserialize::<PspRow>() { // đọc dần, không nạp cả file «stream»
        let t = row?;
        let kind = match ours.get(&t.merchant_ref) { «match»
            None => "MISSING_OURS",                                   // webhook mất? «missing-ours»
            Some(_) if seen.contains(&t.merchant_ref) => "DUPLICATE", // trừ 2 lần «dup»
            Some(p) if p.status != t.status => "STATUS",              // PENDING vs SUCCESS «status»
            Some(p) if p.amount != t.amount || p.fee != t.fee => "AMOUNT", «amount»
            Some(_) => "MATCHED",
        };
        seen.insert(t.merchant_ref.clone());
        repo.save(day, &t.psp_txn_id, kind).await?; // INSERT … ON CONFLICT DO NOTHING «upsert»
    }
    for (r, p) in ours.iter().filter(|(r, _)| !seen.contains(*r)) { «missing-psp»
        let near_end = p.created_at > day.end - chrono::Duration::minutes(10); // sát 24:00 «carry»
        repo.save(day, r, if near_end { "CARRY_OVER" } else { "MISSING_PSP" }).await?; «missing-psp»
    }
    Ok(())
}
`,
  },
};

const SQL = `-- Sổ kép: chỉ INSERT, không UPDATE/DELETE; mỗi nghiệp vụ tổng Nợ = tổng Có
CREATE TABLE ledger_entries (
  id          bigserial PRIMARY KEY,
  txn_id      uuid NOT NULL,                 -- gom các dòng của một nghiệp vụ
  account     text NOT NULL,                 -- psp_receivable, order_payable, fee_expense…
  debit       bigint NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit      bigint NOT NULL DEFAULT 0 CHECK (credit >= 0),
  reason      text NOT NULL,                 -- 'RECON 2026-11-29 ORD-88104 …'
  approved_by text NOT NULL,                 -- 'auto:R1' hoặc tên người duyệt
  created_at  timestamptz NOT NULL DEFAULT now()
);
REVOKE UPDATE, DELETE ON ledger_entries FROM app_rw;

-- Kết quả đối soát: khoá (ngày, mã) → chạy lại không nhân bản
CREATE TABLE recon_results (
  business_date date NOT NULL, match_key text NOT NULL,
  kind  text NOT NULL, diff bigint NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'OPEN',        -- OPEN → AUTO_FIXED / APPROVED
  PRIMARY KEY (business_date, match_key)
);

-- SAI: session UTC → cắt ngày theo UTC, lệch 7 giờ với PSP
-- WHERE created_at::date = '2026-11-29'
-- ĐÚNG: cắt theo múi giờ của PSP
CREATE TEMP TABLE ours AS SELECT * FROM payments
 WHERE created_at >= '2026-11-29 00:00+07' AND created_at < '2026-11-30 00:00+07';
COPY psp_settlement FROM STDIN WITH (FORMAT csv, HEADER true);

-- Ghép hai phía, chỉ lấy dòng lệch
SELECT coalesce(o.merchant_ref, s.merchant_ref) AS ref, o.status AS ours, s.status AS psp,
       s.amount - o.amount AS diff_amount, s.fee - o.fee AS diff_fee
  FROM ours o FULL OUTER JOIN psp_settlement s ON s.merchant_ref = o.merchant_ref
 WHERE o.merchant_ref IS NULL OR s.merchant_ref IS NULL
    OR o.status IS DISTINCT FROM s.status OR o.amount <> s.amount OR o.fee <> s.fee;
-- Trừ trùng: một mã đơn, nhiều giao dịch PSP
SELECT merchant_ref, count(*) FROM psp_settlement GROUP BY 1 HAVING count(*) > 1;

-- SAI: sửa đè dòng cũ
UPDATE payments SET status = 'SUCCESS' WHERE merchant_ref = 'ORD-88104';
UPDATE ledger_entries SET debit = 52000 WHERE txn_id = '7f3c…' AND account = 'fee_expense';
-- ĐÚNG: bút toán điều chỉnh, ghi hôm nay, tham chiếu ngày gốc
INSERT INTO ledger_entries (txn_id, account, debit, credit, reason, approved_by) VALUES
  ('9a1e…', 'fee_expense',    30000, 0, 'RECON 2026-11-29 ORD-88104 phí 52k≠22k', 'ketoan.lan'),
  ('9a1e…', 'psp_receivable', 0, 30000, 'RECON 2026-11-29 ORD-88104 phí 52k≠22k', 'ketoan.lan');
INSERT INTO recon_results VALUES ('2026-11-29', 'ORD-88104', 'AMOUNT', 30000)
  ON CONFLICT (business_date, match_key) DO NOTHING;
`;

/* ---------------- Build ---------------- */

const DAY_NAME: Record<Day, string> = {
  clean: 'ngày sạch',
  webhook: 'webhook bị mất',
  timeout: 'timeout không rõ kết quả',
  fee: 'lệch phí',
  double: 'trừ tiền trùng',
};

function build(inputs: Record<string, unknown>) {
  const day = (Object.keys(SC).includes(String(inputs.day)) ? String(inputs.day) : 'timeout') as Day;
  const fix = String(inputs.fix) === 'overwrite' ? 'overwrite' : 'adjust';
  const tzOk = String(inputs.tz) !== 'mismatch';
  const sc = SC[day];
  const adjust = fix === 'adjust';

  const pspCount = N - BOUNDARY + (day === 'webhook' || day === 'double' ? sc.count : 0);
  const oursCount = tzOk ? N : N - EARLY_29 + EARLY_30;

  const r = recorder<S>({
    stage: 0,
    read: 0,
    rows: [],
    counts: null,
    amounts: null,
    ledger: [],
    pkt: null,
    hl: [],
    hlRow: -1,
    verdict: null,
    run: 1,
  });
  const setKind = (st: S, i: number, k: Kind) => {
    st.rows[i].kind = k;
    st.hlRow = i;
  };

  /* 1 */
  r.step(
    {
      title: 'Cuối ngày 29/11: hai cuốn sổ phải khớp tới từng đồng',
      note: (
        <>
          <p>
            Ngày 29/11 shop có <b>{num(N)} giao dịch</b> thanh toán qua cổng (PSP). Sổ của mình gồm bảng <code>payments</code> (trạng thái từng giao
            dịch) và <code>ledger_entries</code> (sổ kép). PSP gửi file quyết toán <code>settlement_20261129.csv</code> lúc 01:30, tính ngày theo{' '}
            <b>giờ Việt Nam (UTC+7)</b>.
          </p>
          <p>
            02:00 job đối soát chạy. Kịch bản hôm nay: <b>{DAY_NAME[day]}</b>. Mục tiêu: mọi giao dịch được xếp vào đúng một loại, mọi chênh lệch có
            người chịu trách nhiệm, và sổ sách vẫn kiểm toán được.
          </p>
        </>
      ),
      code: 'recon.sql:1-12',
      log: log.app(`recon day=2026-11-29 scenario=${day} fix=${fix} tz=${tzOk ? 'PSP(+07)' : 'UTC'}`),
    },
    (st) => {
      st.hl = ['ours', 'psp'];
    },
  );

  /* 2 */
  r.step(
    {
      title: 'Đã có webhook và retry, vì sao vẫn cần đối soát?',
      note: (
        <>
          <p>
            Webhook có thể mất (deploy trả 502 đúng lúc, PSP chỉ retry vài lần), lời gọi charge có thể timeout mà tiền vẫn bị trừ, PSP có thể tính
            sai phí, code của mình có thể có bug. Mỗi thứ chỉ 0,01–0,1%, nhưng 0,05% của 50.000 là 25 giao dịch/ngày, tức hàng trăm khách mỗi tháng.
          </p>
          <p>
            Đối soát là <b>lưới an toàn cuối cùng</b> và là thứ kế toán, kiểm toán, ngân hàng sẽ hỏi. Thiết kế tổng thể của hệ thanh toán ở bài{' '}
            <i>Payment system</i>; bài này đi sâu vào chính job đối soát.
          </p>
        </>
      ),
      log: log.app('safety net: webhook + retry + daily reconciliation'),
    },
    (st) => {
      st.hl = ['job'];
    },
  );

  /* 3 */
  r.step(
    {
      title: tzOk ? 'Lấy sổ của mình: cắt ngày theo giờ của PSP' : 'Lấy sổ của mình: created_at::date (session UTC)',
      note: tzOk ? (
        <p>
          <code>created_at</code> là <code>timestamptz</code> (lưu UTC). Truy vấn cắt đúng khoảng <code>[29/11 00:00+07, 30/11 00:00+07)</code>, tức
          28/11 17:00Z → 29/11 17:00Z: <b>{num(oursCount)} dòng</b>, cùng định nghĩa "ngày" với file PSP.
        </p>
      ) : (
        <>
          <p>
            Truy vấn viết <code>WHERE created_at::date = '2026-11-29'</code>, chạy trong session có <code>TimeZone = UTC</code>. Ép kiểu sang date
            theo UTC, nên "ngày 29" thành 07:00 sáng 29/11 tới 07:00 sáng 30/11 giờ Việt Nam.
          </p>
          <p>
            Kết quả {num(oursCount)} dòng, chỉ lệch 0,5% so với thực tế, đủ nhỏ để không ai nghi ngờ. Hãy xem nó làm gì ở các bước sau.
          </p>
        </>
      ),
      code: tzOk ? 'recon.sql:24-26' : 'recon.sql:22-23',
      log: log.app(`ours: ${num(oursCount)} rows ${tzOk ? '[2026-11-28T17:00Z, 2026-11-29T17:00Z)' : '[2026-11-29T00:00Z, 2026-11-30T00:00Z)'}`),
    },
    (st) => {
      st.hl = ['ours'];
      st.pkt = { key: 'q', at: 'ours', text: `${num(oursCount)} dòng`, tone: 'hw' };
    },
  );

  /* 4 */
  r.step(
    {
      title: 'Nhận file PSP: kiểm tra trước khi tin',
      note: (
        <p>
          Tải file qua SFTP (hoặc API báo cáo), kiểm chữ ký/sha256 PSP công bố, kiểm header đúng định dạng, đếm dòng khớp dòng tổng ở cuối file:{' '}
          <b>{num(pspCount)} giao dịch</b>. File thiếu hoặc hỏng thì <b>dừng và báo động</b>; đối soát trên file nửa vời sẽ sinh hàng nghìn "PSP
          thiếu" giả.
        </p>
      ),
      code: 'recon.sql:27',
      log: log.net(`sftp get settlement_20261129.csv · ${num(pspCount)} rows · sha256 ok`),
    },
    (st) => {
      st.hl = ['psp'];
      st.pkt = { key: 'f', at: 'psp', text: 'CSV 9,8 MB', tone: 'dns' };
    },
  );

  /* 5 */
  r.step(
    {
      title: 'Đọc stream: map một phía, duyệt phía kia',
      note: (
        <>
          <p>
            Nạp sổ của mình vào một hash map theo <code>merchant_ref</code> (50.000 mục × ~150 byte ≈ 7,5 MB), rồi đọc file PSP <b>từng dòng</b>{' '}
            và tra map: O(n), bộ nhớ không phụ thuộc kích thước file. Shop lớn hàng triệu giao dịch/ngày thì làm y hệt nhưng trong DB: COPY file vào
            bảng tạm rồi FULL OUTER JOIN.
          </p>
        </>
      ),
      code: 'recon:@load,@stream',
      log: log.os('ours map: 50.000 keys (~7.5 MB) · streaming psp rows'),
    },
    (st) => {
      st.stage = 1;
      st.hl = ['job'];
      st.pkt = { key: 'f', at: 'job', text: 'dòng 1…', tone: 'dns' };
    },
  );

  /* 6 */
  r.step(
    {
      title: 'Ghép theo mã tham chiếu, không theo số tiền + giờ',
      note: (
        <>
          <p>
            Khi tạo giao dịch, mình gửi PSP <code>merchant_ref</code> (mã đơn) và lưu lại <code>psp_txn_id</code> PSP trả về. Ghép bằng mã là chính
            xác tuyệt đối. Ghép theo "cùng 350.000đ, cách nhau vài giây" thì sai ngay khi hai khách mua cùng món cùng lúc.
          </p>
          <p>Hai dòng đầu: cùng mã, cùng trạng thái, cùng số tiền, cùng phí → <b>khớp</b>.</p>
        </>
      ),
      code: 'recon:@match',
      log: log.ok('ORD-88101 MATCHED · ORD-88102 MATCHED'),
    },
    (st) => {
      st.stage = 2;
      st.read = 2;
      st.rows.push(
        { key: 'ORD-88101', ours: '350k SUCCESS', psp: '5501 · 350k SUCCESS', kind: 'MATCHED' },
        { key: 'ORD-88102', ours: '1,25tr SUCCESS', psp: '5502 · 1,25tr SUCCESS', kind: 'MATCHED' },
      );
      st.hlRow = 1;
      st.hl = ['table'];
    },
  );

  /* 7: giao dịch 03:12 sáng */
  r.step(
    {
      title: tzOk ? 'ORD-88103 lúc 03:12 sáng: khớp' : 'ORD-88103 lúc 03:12 sáng: "mình thiếu"?!',
      note: tzOk ? (
        <p>
          Giao dịch tạo lúc 03:12 sáng 29/11 giờ Việt Nam (20:12Z ngày 28). Cả hai phía đều coi nó thuộc ngày 29: khớp.
        </p>
      ) : (
        <>
          <p>
            PSP có ORD-88103 (03:12 sáng 29/11 +07), nhưng truy vấn theo UTC lại xếp nó vào ngày <b>28</b> (20:12Z). Map của mình không có mã này → job
            báo <b>mình thiếu</b>. Thực ra không thiếu gì: nó nằm ở lần đối soát hôm qua, và hôm qua nó bị báo "PSP thiếu".
          </p>
        </>
      ),
      code: tzOk ? 'recon:@match' : 'recon:@match,@missing-ours',
      log: tzOk ? log.ok('ORD-88103 MATCHED') : log.warn('ORD-88103 MISSING_OURS (created 2026-11-28T20:12Z)'),
    },
    (st) => {
      st.read = 3;
      st.rows.push({ key: 'ORD-88103', ours: tzOk ? '89k SUCCESS' : '— (ngày 28?)', psp: '5503 · 89k SUCCESS', kind: null });
      setKind(st, 2, tzOk ? 'MATCHED' : 'MISSING_OURS');
    },
  );

  /* 8: dòng kịch bản */
  const r4Note: Record<Day, ReactNode> = {
    clean: (
      <p>
        ORD-88104: cả hai phía 640.000đ SUCCESS, phí 7.040đ (1,1%). Khớp. Ngày sạch trông nhàm chán, và đó là mục tiêu: job vẫn phải chạy và vẫn
        ghi kết quả, vì "không có báo cáo" khác với "báo cáo nói 0 lệch".
      </p>
    ),
    timeout: (
      <>
        <p>
          Lời gọi charge cho ORD-88104 bị timeout sau 30 s. Code ghi <b>PENDING</b> và báo khách "đang xử lý", nhưng PSP thực ra đã trừ tiền:{' '}
          <b>SUCCESS</b>. Khách mất 640.000đ mà đơn chưa được xác nhận, kho chưa giữ hàng.
        </p>
        <p className="muted">Timeout không phải thất bại: nó là "không biết". Phải hỏi lại PSP chứ không được đoán.</p>
      </>
    ),
    webhook: (
      <>
        <p>
          PSP có giao dịch nạp tiền 500.000đ vào tài khoản ảo <code>VA-20291</code> (gắn với ví của user 7781). Giao dịch kiểu này chỉ được tạo ở
          phía mình khi webhook tới. 14:05–14:12 deploy làm endpoint trả 502, PSP retry 3 lần trong 10 phút rồi bỏ. Map không có mã → <b>mình thiếu</b>
          : khách đã chuyển tiền mà ví không tăng.
        </p>
      </>
    ),
    fee: (
      <>
        <p>
          ORD-88104 2.000.000đ, thẻ quốc tế. Sổ của mình tính phí theo hợp đồng 1,1% = 22.000đ; file PSP trừ 52.000đ (2,6%). Trạng thái khớp, số
          tiền gốc khớp, <b>phí lệch 30.000đ</b>.
        </p>
        <p className="muted">Có thể PSP cấu hình sai biểu phí, cũng có thể hợp đồng có phụ phí thẻ quốc tế mà mình quên nhập. Máy không phân xử được.</p>
      </>
    ),
    double: (
      <p>
        PSP-5504 khớp ORD-88104 (450.000đ). Nhưng đọc tiếp file lại gặp <b>PSP-5511</b> cũng mang ORD-88104, cũng SUCCESS: app mobile retry lời gọi
        charge mà không gửi idempotency key, PSP coi là giao dịch mới. Mã đã nằm trong <code>seen</code> → <b>trừ trùng</b>.
      </p>
    ),
  };
  r.step(
    {
      title:
        day === 'clean'
          ? 'ORD-88104: khớp'
          : day === 'timeout'
            ? 'ORD-88104: mình PENDING, PSP SUCCESS'
            : day === 'webhook'
              ? 'VA-20291: PSP có, mình không có'
              : day === 'fee'
                ? 'ORD-88104: phí lệch 30.000đ'
                : 'ORD-88104 xuất hiện hai lần trong file PSP',
      note: r4Note[day],
      code:
        day === 'clean'
          ? 'recon:@match'
          : day === 'timeout'
            ? 'recon:@match,@status'
            : day === 'webhook'
              ? 'recon:@match,@missing-ours'
              : day === 'fee'
                ? 'recon:@match,@amount'
                : 'recon:@match,@dup',
      log:
        day === 'clean'
          ? log.ok('ORD-88104 MATCHED')
          : day === 'double'
            ? [log.ok('ORD-88104 (PSP-5504) MATCHED'), log.warn('ORD-88104 (PSP-5511) DUPLICATE')]
            : log.warn(`${sc.rows[0].key} ${sc.kind}`),
    },
    (st) => {
      st.stage = 3;
      st.read = 3 + sc.rows.length;
      sc.rows.forEach((row, i) => {
        st.rows.push({ ...row });
        setKind(st, st.rows.length - 1, R4_KIND[day][i]);
      });
    },
  );

  /* 9: giao dịch sát nửa đêm */
  r.step(
    {
      title: tzOk ? 'ORD-88105 lúc 23:59:58: chưa có trong file → chờ file mai' : 'ORD-88105 lúc 23:59:58: "PSP thiếu"',
      note: tzOk ? (
        <>
          <p>
            Hết file, còn những mã trong map chưa được đánh dấu <code>seen</code>. ORD-88105 tạo lúc 23:59:58, PSP ghi nhận lúc 00:00:04 ngày 30 nên
            nó nằm trong file ngày mai. Nếu báo "PSP thiếu" ngay thì mỗi đêm có ~{BOUNDARY} báo động giả.
          </p>
          <p>
            Quy tắc: giao dịch trong 10 phút cuối ngày mà chưa thấy → <b>chờ file mai</b> (CARRY_OVER). Chỉ báo động nếu file mai cũng không có.
          </p>
        </>
      ) : (
        <p>
          Với cách cắt ngày theo UTC, ORD-88105 (23:59:58 +07 = 16:59:58Z) nằm giữa "ngày" của mình, không gần mốc cắt nào, nên quy tắc 10 phút không
          áp dụng: báo <b>PSP thiếu</b>. PSP đặt nó vào file ngày 30.
        </p>
      ),
      code: tzOk ? 'recon:@missing-psp,@carry' : 'recon:@missing-psp',
      log: tzOk ? log.os('ORD-88105 CARRY_OVER (created 23:59:58+07)') : log.warn('ORD-88105 MISSING_PSP'),
    },
    (st) => {
      st.stage = 3;
      st.rows.push({ key: 'ORD-88105', ours: '120k SUCCESS', psp: '— (file 30/11)', kind: null });
      setKind(st, st.rows.length - 1, tzOk ? 'CARRY' : 'MISSING_PSP');
      st.pkt = null;
    },
  );

  if (!tzOk) {
    r.step(
      {
        title: 'ORD-88106 lúc 02:40 sáng 30/11 cũng thành "PSP thiếu"',
        note: (
          <p>
            Ngày UTC 29 kéo dài tới 07:00 sáng 30/11 giờ Việt Nam, nên những giao dịch 00:00–07:00 sáng 30 (như ORD-88106 lúc 02:40) bị kéo vào đối
            soát hôm nay. File PSP ngày 29 không có chúng → PSP thiếu. Hai nhóm sai cùng dấu hiệu: mỗi đầu ngày một khoảng 7 giờ trượt nhau.
          </p>
        ),
        code: 'recon:@missing-psp',
        log: log.warn('ORD-88106 MISSING_PSP (created 2026-11-29T19:40Z)'),
      },
      (st) => {
        st.rows.push({ key: 'ORD-88106', ours: '275k SUCCESS', psp: '— (file 30/11)', kind: null });
        setKind(st, st.rows.length - 1, 'MISSING_PSP');
      },
    );
  }

  /* Bộ đếm toàn ngày */
  const counts: Partial<Record<Kind, number>> = {};
  const amounts: Partial<Record<Kind, number>> = {};
  const scenarioHitsOurs = sc.kind === 'STATUS' || sc.kind === 'AMOUNT' ? sc.count : 0;
  if (tzOk) {
    counts.MATCHED = N - BOUNDARY - scenarioHitsOurs;
    counts.CARRY = BOUNDARY;
    amounts.CARRY = BOUNDARY * AVG;
  } else {
    counts.MATCHED = N - EARLY_29 - BOUNDARY - scenarioHitsOurs;
    counts.MISSING_OURS = EARLY_29;
    amounts.MISSING_OURS = EARLY_29 * AVG;
    counts.MISSING_PSP = EARLY_30 + BOUNDARY;
    amounts.MISSING_PSP = (EARLY_30 + BOUNDARY) * AVG;
  }
  if (sc.kind) {
    counts[sc.kind] = (counts[sc.kind] ?? 0) + sc.count;
    amounts[sc.kind] = (amounts[sc.kind] ?? 0) + sc.amount;
  }
  const issueAmount = Object.entries(amounts)
    .filter(([kk]) => kk !== 'CARRY')
    .reduce((a, [, v]) => a + (v ?? 0), 0);
  const issueCount = Object.entries(counts)
    .filter(([kk]) => kk !== 'MATCHED' && kk !== 'CARRY')
    .reduce((a, [, v]) => a + (v ?? 0), 0);

  r.step(
    {
      title: `Hết file: ${num(issueCount)} ngoại lệ, ${vnd(issueAmount)} cần xử lý`,
      note: (
        <>
          <p>
            Job đọc xong {num(pspCount)} dòng PSP, duyệt phần còn lại của map, ghi mỗi kết quả vào <code>recon_results</code> với khoá{' '}
            <code>(business_date, match_key)</code>. Bảng bên phải là bộ đếm của <b>toàn ngày</b>, không chỉ các dòng mẫu.
          </p>
          <p>
            {issueCount === 0
              ? 'Không có ngoại lệ nào; chỉ còn vài giao dịch sát nửa đêm chờ file mai.'
              : tzOk
                ? `${num(issueCount)} ngoại lệ thật, đều thuộc một loại: đúng kịch bản "${DAY_NAME[day]}".`
                : `${num(issueCount)} ngoại lệ, hơn ${num(EARLY_29 + EARLY_30)} là do cách cắt ngày. Số tiền "lệch" lên tới hàng tỉ đồng: đủ để kế toán hoảng, và đủ để vùi lấp ngoại lệ thật.`}
          </p>
        </>
      ),
      code: 'recon:@upsert,@missing-psp',
      log: issueCount ? log.warn(`recon done: ${num(issueCount)} exceptions, ${vnd(issueAmount)}`) : log.ok('recon done: 0 exceptions'),
    },
    (st) => {
      st.stage = 4;
      st.read = pspCount;
      st.counts = counts;
      st.amounts = amounts;
      st.hlRow = -1;
      st.hl = ['counts'];
      st.verdict = issueCount ? { text: `${num(issueCount)} ngoại lệ mở`, tone: tzOk ? 'kernel' : 'danger' } : { text: '0 ngoại lệ', tone: 'ok' };
    },
  );

  if (!tzOk) {
    r.step(
      {
        title: 'Báo động giả do múi giờ: sửa truy vấn rồi chạy lại',
        note: (
          <>
            <p>
              Dấu hiệu nhận ra: "mình thiếu" và "PSP thiếu" xuất hiện <b>thành cặp đối xứng</b>, đều tập trung vào khung 00:00–07:00 giờ Việt Nam, và
              giao dịch "thiếu" hôm nay xuất hiện ở file hôm qua/mai. Sửa: cắt ngày bằng khoảng <code>timestamptz</code> theo múi giờ của PSP, không
              dùng <code>::date</code> phụ thuộc session.
            </p>
            <p>
              Sau khi sửa, chạy lại job: nhờ khoá <code>(business_date, match_key)</code> kết quả cũ được thay bằng kết quả đúng, không sinh bản sao.
              Các bước sau giả định đã chạy lại với cách cắt đúng.
            </p>
          </>
        ),
        code: 'recon.sql:22-26',
        log: log.app("fix: created_at >= '2026-11-29 00:00+07' AND created_at < '2026-11-30 00:00+07' → rerun"),
      },
      (st) => {
        const c: Partial<Record<Kind, number>> = { MATCHED: N - BOUNDARY - scenarioHitsOurs, CARRY: BOUNDARY };
        const a: Partial<Record<Kind, number>> = { CARRY: BOUNDARY * AVG };
        if (sc.kind) {
          c[sc.kind] = sc.count;
          a[sc.kind] = sc.amount;
        }
        st.counts = c;
        st.amounts = a;
        st.rows = st.rows.filter((x) => x.key !== 'ORD-88106');
        st.rows.forEach((x) => {
          if (x.key === 'ORD-88103') {
            x.ours = '89k SUCCESS';
            x.kind = 'MATCHED';
          }
          if (x.key === 'ORD-88105') x.kind = 'CARRY';
        });
        st.run = 2;
        st.verdict = sc.kind ? { text: `${num(sc.count)} ngoại lệ mở`, tone: 'kernel' } : { text: '0 ngoại lệ', tone: 'ok' };
        st.hl = ['counts', 'ours'];
      },
    );
  }

  /* Kiểm tổng tiền */
  r.step(
    {
      title: 'Kiểm tổng: tiền PSP chuyển về phải bằng gross − phí − hoàn',
      note: (
        <>
          <p>
            Ngoài từng dòng, so cả <b>tổng</b>: 50.000 giao dịch × trung bình 410.000đ ≈ 20,5 tỷ gross, phí ~1,1% ≈ 225,5 triệu, nên khoản PSP
            chuyển về ngân hàng ngày 30/11 (payout T+1) phải xấp xỉ 20,27 tỷ. Khi tiền về, đối soát lần hai với sao kê ngân hàng: đối soát <b>ba
            chiều</b> sổ mình – PSP – ngân hàng.
          </p>
          <p className="muted">
            Từng dòng khớp hết mà tổng vẫn lệch nghĩa là có khoản không nằm trong file giao dịch: phí tháng, chargeback, khoản giữ lại (reserve).
          </p>
        </>
      ),
      code: 'recon.sql:29-34',
      log: log.app('gross ≈ 20.500.000.000đ · fee ≈ 225.500.000đ · expected payout 2026-11-30 ≈ 20.274.500.000đ'),
    },
    (st) => {
      st.hl = ['counts'];
    },
  );

  /* Phân luồng xử lý */
  r.step(
    {
      title: 'Phân luồng: tự sửa có quy tắc, còn lại cho người duyệt',
      note: (
        <>
          <p>
            Chỉ tự sửa những nhóm mà <b>sự thật kiểm chứng được bằng máy</b> và hành động an toàn khi chạy lặp: R1 trạng thái treo → hỏi lại PSP bằng
            API; R2 nạp VA mà mình thiếu → xác minh qua API rồi ghi nhận; R3 trừ trùng → hoàn tiền giao dịch thừa.
          </p>
          <p>
            Lệch phí, lệch số tiền, PSP thiếu (mình ghi SUCCESS mà PSP không có: dấu hiệu bug nghiêm trọng) → <b>hàng chờ người duyệt</b>, có hạn xử
            lý và người chịu trách nhiệm. Mỗi quy tắc tự động có trần: quá 50 giao dịch hoặc quá 20 triệu/ngày thì dừng và gọi người.
          </p>
        </>
      ),
      log: log.app('rules: R1 status→query PSP · R2 missing VA→verify · R3 dup→refund · khác→review queue'),
    },
    (st) => {
      st.hl = ['counts'];
    },
  );

  /* Xử lý theo kịch bản */
  type Fix = { title: string; note: ReactNode; code: string; logs: ReturnType<typeof log.app>[]; ledger?: string[][] };
  const L = (rows: string[][]) => rows;
  const fixes: Fix[] = [];
  if (day === 'clean') {
    fixes.push({
      title: 'Ngày sạch: không sửa gì, nhưng vẫn ghi biên bản',
      note: (
        <p>
          Không có ngoại lệ để xử lý. Job vẫn ghi một dòng tổng kết ngày (số dòng hai phía, tổng tiền hai phía, 0 ngoại lệ, {BOUNDARY} chờ file mai) và
          gửi báo cáo. Kế toán chốt sổ ngày 29 dựa trên biên bản đó; tổng tiền PSP sẽ chuyển về tài khoản ngân hàng (T+1) cũng được đối chiếu với con
          số này.
        </p>
      ),
      code: 'recon.sql:14-20',
      logs: [log.ok('recon_summary 2026-11-29: ours=50000 psp=49988 exceptions=0 carry=12')],
    });
  } else if (day === 'timeout') {
    fixes.push({
      title: 'R1: hỏi lại PSP bằng API cho giao dịch treo',
      note: (
        <p>
          Không tin file một mình, cũng không tin trạng thái PENDING: gọi <code>GET /v1/payments?merchant_ref=ORD-88104</code> → <b>SUCCESS</b>, khớp
          file. Trong 14 giao dịch treo: 14 SUCCESS. (6 giao dịch PENDING khác không có trong file, API trả NOT_FOUND → chuyển FAILED, không trừ
          tiền ai.)
        </p>
      ),
      code: 'recon:@status',
      logs: [log.net('GET psp/v1/payments?merchant_ref=ORD-88104 → SUCCESS'), log.app('R1: 14 SUCCESS · 6 NOT_FOUND→FAILED')],
    });
    fixes.push({
      title: adjust ? 'Chuyển trạng thái qua state machine + bút toán' : 'Sửa đè: UPDATE payments, ghi lùi ledger',
      note: adjust ? (
        <p>
          Trạng thái đi theo state machine (<code>PENDING → SUCCESS</code>, ghi một dòng <code>payment_events</code> với lý do RECON), đơn được xác
          nhận và giữ hàng; nếu hàng đã hết thì hoàn tiền thay vì giao. Tiền vào sổ bằng các bút toán <b>mới</b>, ghi hôm nay, lý do tham chiếu ngày
          29: Nợ phải thu PSP / Có tiền khách trả cho đơn, kèm phí.
        </p>
      ) : (
        <p>
          Script chạy <code>UPDATE payments SET status = 'SUCCESS'</code> và chèn ledger với <code>created_at = '2026-11-29'</code> để "cho đúng
          ngày". Đơn được xác nhận, khách vui. Nhưng sổ ngày 29 mà kế toán đã chốt lúc 01:00 vừa đổi số dư sau lưng mọi người.
        </p>
      ),
      code: adjust ? 'recon.sql:41-44' : 'recon.sql:38-39',
      logs: [log.ok(adjust ? 'payment_events +1 (PENDING→SUCCESS, RECON) · ledger +4' : 'UPDATE payments 1 · INSERT ledger (backdated 2026-11-29)')],
      ledger: adjust
        ? L([
            ['psp_receivable', '640.000', '', 'RECON 29/11 ORD-88104 PENDING→SUCCESS', 'auto:R1'],
            ['order_payable', '', '640.000', 'RECON 29/11 ORD-88104 PENDING→SUCCESS', 'auto:R1'],
            ['fee_expense', '7.040', '', 'RECON 29/11 ORD-88104 phí 1,1%', 'auto:R1'],
            ['psp_receivable', '', '7.040', 'RECON 29/11 ORD-88104 phí 1,1%', 'auto:R1'],
          ])
        : L([
            ['payments', 'ORD-88104', 'status', 'PENDING → SUCCESS', '?'],
            ['ledger', '29/11 (lùi)', '+640.000', 'không lý do', '?'],
          ]),
    });
  } else if (day === 'webhook') {
    fixes.push({
      title: 'R2: xác minh giao dịch VA qua API, tìm chủ ví',
      note: (
        <p>
          Gọi API PSP với <code>psp_txn_id = 5520</code> → SUCCESS, 500.000đ, vào VA-20291. VA ánh xạ 1-1 tới user 7781, nên quy tắc tự động được phép
          ghi nhận. 37 giao dịch cùng loại, tổng 18,5 triệu, dưới trần của R2. Song song: mở ticket sửa gốc (endpoint webhook phải trả 200 ngay sau khi
          lưu inbox, và deploy phải drain request).
        </p>
      ),
      code: 'recon:@missing-ours',
      logs: [log.net('GET psp/v1/transactions/5520 → SUCCESS 500000 VA-20291'), log.app('R2: 37 VA top-ups, 18.500.000đ ≤ cap')],
    });
    fixes.push({
      title: adjust ? 'Ghi nhận nạp tiền bằng bút toán' : 'Sửa đè: UPDATE wallets cộng thẳng số dư',
      note: adjust ? (
        <p>
          Tạo payment cho PSP-5520 (nguồn: RECON), cộng ví bằng bút toán: Nợ phải thu PSP 500.000 / Có ví user 7781 500.000. Số dư ví luôn bằng tổng
          bút toán của tài khoản ví, nên kiểm tra chéo được bất kỳ lúc nào.
        </p>
      ) : (
        <p>
          Script chạy <code>UPDATE wallets SET balance = balance + 500000 WHERE user_id = 7781</code>. Khách có tiền, nhưng giờ số dư ví{' '}
          <b>không còn bằng</b> tổng bút toán của ví: lần đối chiếu số dư tới sẽ báo lệch 500.000đ mà không ai nhớ vì sao.
        </p>
      ),
      code: adjust ? 'recon.sql:41-44' : 'recon.sql:38-39',
      logs: [log.ok(adjust ? 'payment PSP-5520 created (RECON) · ledger +2' : 'UPDATE wallets 1 (không có ledger)')],
      ledger: adjust
        ? L([
            ['psp_receivable', '500.000', '', 'RECON 29/11 PSP-5520 nạp VA-20291', 'auto:R2'],
            ['wallet:7781', '', '500.000', 'RECON 29/11 PSP-5520 nạp VA-20291', 'auto:R2'],
          ])
        : L([['wallets', 'user 7781', 'balance', '+500.000', '?']]),
    });
  } else if (day === 'fee') {
    fixes.push({
      title: 'Lệch phí: không tự sửa, vào hàng chờ kế toán',
      note: (
        <p>
          1.140 giao dịch thẻ quốc tế, tổng lệch 21,66 triệu. Máy không biết ai đúng: hợp đồng có phụ phí thẻ quốc tế không? Hàng chờ gom theo{' '}
          <b>nguyên nhân</b> (một dòng "phí thẻ quốc tế 2,6% thay vì 1,1%", không phải 1.140 dòng rời), gắn người duyệt và hạn 2 ngày làm việc.
        </p>
      ),
      code: 'recon:@amount',
      logs: [log.warn('review queue: AMOUNT/fee × 1140 → group "intl card 2.6% vs 1.1%" → ketoan.lan')],
    });
    fixes.push({
      title: adjust ? 'Kế toán duyệt: bút toán điều chỉnh phí + khiếu nại PSP' : 'Sửa đè: UPDATE số phí trong ledger',
      note: adjust ? (
        <p>
          Kế toán đối chiếu hợp đồng: PSP áp sai biểu phí. Ghi nhận chi phí thực tế bằng bút toán mới (Nợ chi phí phí thanh toán / Có phải thu PSP,
          30.000đ mỗi giao dịch, người duyệt <code>ketoan.lan</code>) và gửi PSP yêu cầu hoàn 21,66 triệu. Khi PSP hoàn, thêm một cặp bút toán
          ngược lại. Mọi bước đều để lại dấu vết.
        </p>
      ) : (
        <p>
          Script chạy <code>UPDATE ledger_entries SET debit = 52000</code> cho dòng phí cũ. Số khớp file PSP, ngoại lệ biến mất, và cũng biến mất luôn
          bằng chứng rằng PSP thu sai 21,66 triệu: không còn ai để đòi lại.
        </p>
      ),
      code: adjust ? 'recon.sql:41-44' : 'recon.sql:40',
      logs: [log.ok(adjust ? 'ledger +2 (approved_by=ketoan.lan) · claim PSP 21.660.000đ' : 'UPDATE ledger_entries 1140')],
      ledger: adjust
        ? L([
            ['fee_expense', '30.000', '', 'RECON 29/11 ORD-88104 phí 52k≠22k', 'ketoan.lan'],
            ['psp_receivable', '', '30.000', 'RECON 29/11 ORD-88104 phí 52k≠22k', 'ketoan.lan'],
          ])
        : L([['ledger', 'ORD-88104 fee', 'debit', '22.000 → 52.000', '?']]),
    });
  } else {
    fixes.push({
      title: 'R3: hoàn tiền giao dịch trùng với idempotency key',
      note: (
        <p>
          Giữ giao dịch đầu (PSP-5504, đã gắn với đơn), hoàn giao dịch thừa: <code>POST /v1/refunds</code> cho PSP-5511 với header{' '}
          <code>Idempotency-Key: refund:PSP-5511</code>. Job chết rồi chạy lại cũng chỉ ra đúng một lệnh hoàn. 3 giao dịch trùng hôm nay, 1,35 triệu.
          Sửa gốc: app gửi idempotency key cho lời gọi charge.
        </p>
      ),
      code: 'recon:@dup',
      logs: [log.net('POST psp/v1/refunds {payment: 5511} Idempotency-Key: refund:PSP-5511 → 201')],
    });
    fixes.push({
      title: adjust ? 'Ghi nhận giao dịch thừa và lệnh hoàn bằng bút toán' : 'Sửa đè: hoàn tiền nhưng sổ không có gì',
      note: adjust ? (
        <p>
          Hai cặp bút toán: ghi nhận PSP-5511 (Nợ phải thu PSP / Có phải trả hoàn khách), rồi lệnh hoàn (Nợ phải trả hoàn khách / Có phải thu PSP).
          Tài khoản "phải trả hoàn" về 0 khi PSP xác nhận hoàn xong: số dư khác 0 kéo dài là dấu hiệu lệnh hoàn bị kẹt.
        </p>
      ) : (
        <p>
          Lệnh hoàn đã gửi, nhưng sổ không ghi gì vì "giao dịch trùng đâu phải của mình". Cuối tháng tiền PSP chuyển về thiếu 1,35 triệu so với sổ,
          và lại thêm một lần đối soát bằng tay.
        </p>
      ),
      code: adjust ? 'recon.sql:41-44' : 'recon.sql:38-39',
      logs: [log.ok(adjust ? 'ledger +4 (auto:R3)' : 'refund sent · ledger +0')],
      ledger: adjust
        ? L([
            ['psp_receivable', '450.000', '', 'RECON 29/11 PSP-5511 trùng ORD-88104', 'auto:R3'],
            ['refund_payable', '', '450.000', 'RECON 29/11 PSP-5511 trùng ORD-88104', 'auto:R3'],
            ['refund_payable', '450.000', '', 'hoàn PSP-5511', 'auto:R3'],
            ['psp_receivable', '', '450.000', 'hoàn PSP-5511', 'auto:R3'],
          ])
        : L([['refunds', 'PSP-5511', '450.000', 'không bút toán', '?']]),
    });
  }
  fixes.forEach((f, i) => {
    const last = i === fixes.length - 1;
    r.step({ title: f.title, note: f.note, code: f.code, log: f.logs }, (st) => {
      if (f.ledger) st.ledger = f.ledger;
      st.hl = f.ledger ? ['ledger'] : ['job'];
      const idx = st.rows.findIndex((x) => x.kind !== null && x.kind !== 'MATCHED' && x.kind !== 'CARRY');
      st.hlRow = idx;
      if (last && sc.kind) {
        st.verdict = adjust ? { text: 'đã xử lý, có dấu vết', tone: 'ok' } : { text: 'đã sửa, mất dấu vết', tone: 'danger' };
      }
      st.pkt = !last && day !== 'clean' ? { key: 'api', at: 'psp', text: 'API PSP', tone: 'dns' } : null;
    });
  });

  /* Kiểm toán */
  r.step(
    {
      title: adjust ? 'Một tuần sau, kiểm toán hỏi: trả lời được từng đồng' : 'Một tuần sau, kiểm toán hỏi: không ai trả lời được',
      note: adjust ? (
        <>
          <p>
            Sổ ngày 29 vẫn y như lúc chốt. Mọi điều chỉnh là dòng mới: ai duyệt, lúc nào, vì sao, tham chiếu giao dịch nào. Mỗi nghiệp vụ tổng Nợ = tổng
            Có, nên <code>SELECT sum(debit) - sum(credit) FROM ledger_entries</code> luôn bằng 0; lệch là có bug ở đâu đó.
          </p>
          <p className="muted">Đây là cách ngân hàng làm từ trước khi có máy tính: không tẩy xoá, chỉ ghi thêm bút toán đảo/điều chỉnh.</p>
        </>
      ) : (
        <>
          <p>
            Báo cáo doanh thu ngày 29 gửi ban giám đốc hôm 30 khác với số trong hệ thống hôm nay. Không có dòng nào cho biết ai sửa, vì sao, ai duyệt.
            Kiểm toán không ký được; tệ hơn, một người có quyền chạy UPDATE có thể rút tiền mà không để lại dấu vết.
          </p>
          <p>
            Cách phòng: <code>REVOKE UPDATE, DELETE</code> trên ledger cho user ứng dụng, và mọi điều chỉnh đi qua bút toán có người duyệt.
          </p>
        </>
      ),
      code: adjust ? 'recon.sql:1-12' : 'recon.sql:12',
      log: adjust ? log.ok('trial balance: Σdebit − Σcredit = 0 · 29/11 unchanged') : log.warn('audit: số dư 29/11 đổi sau khi chốt, không có người duyệt'),
    },
    (st) => {
      st.hl = ['ledger'];
      st.pkt = null;
    },
  );

  /* Chạy lại */
  r.step(
    {
      title: 'Job chết giữa chừng, chạy lại: cùng một kết quả',
      note: adjust ? (
        <>
          <p>
            Lần chạy thứ hai (pod bị evict lúc 60%, CronJob chạy lại). Mọi lần ghi đều có khoá tự nhiên: kết quả theo{' '}
            <code>(business_date, match_key)</code> với <code>ON CONFLICT DO NOTHING</code>, hoàn tiền theo idempotency key, bút toán điều chỉnh theo
            khoá <code>RECON:ngày:mã:quy tắc</code>. Lần hai: 0 hành động mới, bộ đếm y hệt.
          </p>
        </>
      ) : (
        <>
          <p>
            Lần chạy thứ hai thấy các dòng đã bị sửa đè nên giờ "khớp": kết quả lần 2 <b>khác</b> lần 1, biên bản ngày 29 không tái lập được nữa.
            Phần ghi kết quả vẫn idempotent nhờ khoá, nhưng dữ liệu đầu vào đã bị chính job thay đổi.
          </p>
        </>
      ),
      code: 'recon.sql:45-46',
      log: adjust ? log.ok('rerun #2: 0 new actions · counts identical') : log.warn('rerun #2: exceptions 0 (dữ liệu gốc đã bị sửa) ≠ run #1'),
    },
    (st) => {
      st.run += 1;
      st.hl = ['job', 'counts'];
    },
  );

  /* Ngày hôm sau */
  r.step(
    {
      title: 'Đêm 30/11: ORD-88105 có trong file mới',
      note: (
        <p>
          Job ngày 30 đọc thêm danh sách CARRY_OVER của ngày 29: ORD-88105 xuất hiện trong file 30/11 (PSP ghi nhận 00:00:04) → đóng là khớp, ghi chú
          "ngày PSP = 30/11". Nếu file 30 cũng không có thì nó mới thành "PSP thiếu" thật và vào hàng chờ: mình nói SUCCESS mà PSP không có tiền là
          loại nguy hiểm nhất.
        </p>
      ),
      code: 'recon:@carry',
      log: log.ok('2026-11-30: carry ORD-88105 → MATCHED (psp_date=2026-11-30)'),
    },
    (st) => {
      const i = st.rows.findIndex((x) => x.key === 'ORD-88105');
      if (i >= 0) {
        st.rows[i].psp = '5509 · 120k (file 30)';
        st.rows[i].kind = 'MATCHED';
        st.hlRow = i;
      }
      if (st.counts) {
        st.counts = { ...st.counts, MATCHED: (st.counts.MATCHED ?? 0) + BOUNDARY, CARRY: 0 };
        st.amounts = { ...st.amounts, CARRY: 0 };
      }
      st.hl = ['table'];
    },
  );

  /* Số đo vận hành */
  r.step(
    {
      title: 'Số đo vận hành của đối soát',
      note: (
        <p>
          Theo dõi hằng ngày: tỉ lệ khớp (mục tiêu &gt; 99,95%), số ngoại lệ mở và <b>tuổi</b> của ngoại lệ cũ nhất (cảnh báo &gt; 3 ngày), tổng tiền
          đang treo theo loại, file PSP tới trễ (cảnh báo nếu 03:00 chưa có). Đột biến một loại là tín hiệu sự cố: 37 "mình thiếu" trong 7 phút liền
          nhau thì đi tìm deploy lúc đó.
        </p>
      ),
      log: log.os('recon_match_ratio=0.9997 · open_exceptions=0 · oldest_open_age=0d'),
    },
    (st) => {
      st.hl = ['counts'];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Đối soát = cắt ngày đúng múi giờ của PSP → ghép theo mã tham chiếu bằng FULL OUTER JOIN/hash map → phân loại (khớp, lệch trạng thái, mình
            thiếu, PSP thiếu, lệch tiền, trùng, chờ file mai) → tự sửa có quy tắc và có trần, còn lại cho người duyệt → mọi điều chỉnh là bút toán mới,
            cân Nợ/Có → chạy lại bao nhiêu lần cũng ra một kết quả.
          </p>
          <p>
            Thử đổi Inputs: <b>Cắt ngày = UTC</b> để thấy hàng nghìn báo động giả; <b>Cách sửa = sửa đè</b> để thấy sổ mất dấu vết; lần lượt các
            kịch bản ngày để xem mỗi loại lệch cần hành động gì.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    (st) => {
      st.hl = [];
      st.hlRow = -1;
    },
  );

  return r.frames;
}

/* ---------------- View ---------------- */

const PKT: Record<At, [number, number]> = { ours: [145, 122], job: [480, 122], psp: [815, 122] };
const STAGES = ['đọc', 'ghép', 'phân loại', 'ghi KQ'];
const KIND_ORDER: Kind[] = ['MATCHED', 'STATUS', 'MISSING_OURS', 'MISSING_PSP', 'AMOUNT', 'DUP', 'CARRY'];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const tzOk = String(inputs.tz ?? 'match') !== 'mismatch' || s.run > 1;
  const adjust = String(inputs.fix ?? 'adjust') !== 'overwrite';
  const h = (x: string) => s.hl.includes(x);
  const kinds = s.counts ? KIND_ORDER.filter((kk) => (s.counts![kk] ?? 0) > 0 || kk === 'MATCHED') : [];
  const total = s.amounts ? Object.entries(s.amounts).filter(([kk]) => kk !== 'CARRY').reduce((a, [, v]) => a + (v ?? 0), 0) : 0;

  return (
    <Stage label="Đối soát giao dịch với cổng thanh toán">
      <Label x={20} y={24} size={17} weight={700}>
        Đối soát ngày 29/11 · lần chạy #{s.run}
      </Label>

      <Box x={20} y={36} w={250} h={90} title="Sổ của mình" sub="payments + ledger_entries" tone="hw" active={h('ours')}>
        <text x={12} y={64} className="mono" fontSize={11}>
          {tzOk ? '29/11 00:00 → 24:00 (+07)' : '29/11 07:00 → 30/11 07:00 (+07)'}
        </text>
      </Box>
      <Box x={290} y={36} w={380} h={90} title="Job đối soát" sub={`đã đọc ${num(s.read)} dòng PSP`} tone="app" active={h('job')}>
        {STAGES.map((t, i) => (
          <Pill key={t} x={12 + i * 90} y={50} text={t} tone={s.stage === i + 1 ? 'app' : s.stage > i + 1 ? 'ok' : 'muted'} solid={s.stage === i + 1} />
        ))}
      </Box>
      <Box x={690} y={36} w={250} h={90} title="File PSP (UTC+7)" sub="settlement_20261129.csv" tone="dns" active={h('psp')}>
        <text x={12} y={64} className="mono" fontSize={11}>
          29/11 00:00 → 24:00 (+07)
        </text>
      </Box>

      <Html x={20} y={136} w={600} h={232}>
        <MiniTable
          title="Bảng ghép (dòng mẫu) · theo merchant_ref"
          tone="app"
          head={['merchant_ref', 'Mình', 'PSP', 'Phân loại']}
          rows={s.rows.map((x) => [
            x.key,
            x.ours,
            x.psp,
            x.kind ? (
              <b key="k" style={{ color: `var(--c-${KIND[x.kind].tone})` }}>
                {KIND[x.kind].label}
              </b>
            ) : (
              '…'
            ),
          ])}
          highlight={s.hlRow >= 0 ? [s.hlRow] : []}
          empty="(chưa ghép dòng nào)"
        />
      </Html>

      <Html x={636} y={136} w={304} h={232}>
        <MiniTable
          title="Bộ đếm toàn ngày"
          tone={h('counts') ? 'kernel' : 'muted'}
          head={['Loại', 'Số GD', 'Số tiền']}
          rows={[
            ...kinds.map((kk) => [
              <span key="l" style={{ color: `var(--c-${KIND[kk].tone})` }}>
                {KIND[kk].label}
              </span>,
              num(s.counts![kk] ?? 0),
              kk === 'MATCHED' ? '' : vnd(s.amounts?.[kk] ?? 0),
            ]),
            ...(s.counts ? [[<b key="t">cần xử lý</b>, '', <b key="v">{vnd(total)}</b>]] : []),
          ]}
          empty="(chạy xong mới có)"
        />
      </Html>

      <Label x={20} y={390} size={14} weight={600}>
        {adjust ? 'ledger_entries: bút toán điều chỉnh (chỉ thêm)' : 'Sửa đè: những gì bị thay đổi'}
      </Label>
      {s.verdict && <Pill x={640} y={376} text={s.verdict.text} tone={s.verdict.tone} solid />}
      <Html x={20} y={398} w={920} h={136}>
        <MiniTable
          tone={adjust ? 'ok' : 'danger'}
          head={adjust ? ['Tài khoản', 'Nợ', 'Có', 'Lý do', 'Duyệt'] : ['Bảng', 'Dòng', 'Cột', 'Thay đổi', 'Ai / vì sao']}
          rows={s.ledger}
          highlight={h('ledger') ? s.ledger.map((_, i) => i) : []}
          empty="(chưa có điều chỉnh)"
        />
      </Html>

      {s.pkt && <Packet key={s.pkt.key} x={PKT[s.pkt.at][0]} y={PKT[s.pkt.at][1]} layers={[{ text: s.pkt.text, tone: s.pkt.tone }]} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần</h2>
      <p>
        Hệ thanh toán có hai cuốn sổ độc lập: của mình và của cổng thanh toán (PSP). Webhook, retry và idempotency xử lý gần hết trường hợp, nhưng
        "gần hết" ở 50.000 giao dịch/ngày vẫn là vài chục khách bị trừ tiền mà đơn không xác nhận, vài chục lần nạp ví không vào, vài triệu tiền phí
        thu sai. Đối soát hằng ngày là lưới an toàn cuối cùng và là bằng chứng cho kế toán, kiểm toán. Thiết kế tổng thể xem ở{' '}
        <a href="#/lesson/payment-system">Payment system</a>; webhook ở <a href="#/lesson/webhooks">Webhooks</a>; chống trừ trùng ở{' '}
        <a href="#/lesson/idempotency-key">Idempotency key</a>.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Cắt ngày đúng</b>: dùng định nghĩa ngày của PSP (thường UTC+7 với cổng Việt Nam), lọc <code>timestamptz</code> bằng khoảng nửa mở; xem{' '}
          <a href="#/lesson/timestamps-timezone">Timestamp & múi giờ</a>.
        </li>
        <li>
          <b>Kiểm tra file</b>: checksum, header, số dòng; file hỏng thì dừng.
        </li>
        <li>
          <b>Ghép theo mã</b>: <code>merchant_ref</code> / <code>psp_txn_id</code>; hash map + stream, hoặc COPY vào bảng tạm rồi{' '}
          <a href="#/lesson/sql-joins">FULL OUTER JOIN</a>.
        </li>
        <li>
          <b>Phân loại</b> và <b>phân luồng</b>: tự sửa có quy tắc và có trần; còn lại vào hàng chờ người duyệt, gom theo nguyên nhân.
        </li>
        <li>
          <b>Sửa bằng bút toán</b>: không UPDATE/DELETE sổ, chỉ thêm bút toán điều chỉnh cân Nợ/Có, có lý do và người duyệt; cùng nguyên tắc với{' '}
          <a href="#/lesson/wallet-transfer">Chuyển tiền giữa ví</a>.
        </li>
        <li>
          <b>Idempotent</b>: khoá <code>(ngày, mã)</code> cho kết quả, idempotency key cho lệnh hoàn, khoá tự nhiên cho bút toán.
        </li>
      </ol>

      <h2>Bảng phân loại và hành động</h2>
      <table>
        <thead>
          <tr>
            <th>Loại</th>
            <th>Nguyên nhân hay gặp</th>
            <th>Hành động</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Lệch trạng thái (mình PENDING, PSP SUCCESS)</td>
            <td>Timeout khi gọi charge, webhook chậm</td>
            <td>Tự động: hỏi API PSP, chuyển trạng thái, bút toán, xác nhận đơn hoặc hoàn</td>
          </tr>
          <tr>
            <td>Mình thiếu</td>
            <td>Webhook mất, giao dịch tạo từ phía PSP (VA, QR tĩnh)</td>
            <td>Tự động nếu xác minh được và biết chủ; không thì người duyệt</td>
          </tr>
          <tr>
            <td>PSP thiếu (mình SUCCESS)</td>
            <td>Bug ghi SUCCESS sai, cắt ngày sai, giao dịch sát nửa đêm</td>
            <td>Chờ file mai nếu sát mốc; còn lại báo động mức cao, người điều tra</td>
          </tr>
          <tr>
            <td>Lệch số tiền / phí</td>
            <td>Biểu phí sai, hoàn một phần, tỉ giá</td>
            <td>Người duyệt; bút toán điều chỉnh; khiếu nại PSP</td>
          </tr>
          <tr>
            <td>Trừ trùng</td>
            <td>Retry không idempotency key</td>
            <td>Tự động hoàn giao dịch thừa với idempotency key; sửa client</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <code>created_at::date</code> trong session UTC: lệch 7 giờ, sinh hàng nghìn cặp "mình thiếu / PSP thiếu" giả.
        </li>
        <li>Báo "PSP thiếu" ngay với giao dịch sát nửa đêm thay vì chờ file ngày sau.</li>
        <li>Ghép theo số tiền + thời gian thay vì mã tham chiếu.</li>
        <li>Coi timeout là thất bại rồi cho khách thanh toán lại: chính là nguồn của trừ trùng.</li>
        <li>Sửa đè dòng cũ "cho khớp": mất dấu vết, đổi số của kỳ đã chốt, xoá luôn bằng chứng để đòi PSP.</li>
        <li>Tự động hoá không có trần: một bug trong quy tắc hoàn tiền có thể hoàn hàng nghìn giao dịch trong một đêm.</li>
        <li>Dùng số thực (float) cho tiền: dùng số nguyên đồng (bigint) hoặc numeric.</li>
      </ul>

      <h2>Liên hệ thực tế: tự quan sát</h2>
      <pre>
        <code>{`-- Múi giờ của session (thủ phạm của ::date)
SHOW TimeZone;
SELECT '2026-11-29 03:12+07'::timestamptz::date;          -- ra 2026-11-28 nếu session UTC
-- Nạp file và ghép
\\copy psp_settlement FROM 'settlement_20261129.csv' WITH (FORMAT csv, HEADER true)
SELECT kind, count(*), sum(diff) FROM recon_results WHERE business_date = '2026-11-29' GROUP BY 1;
-- Sổ có cân không
SELECT sum(debit) - sum(credit) AS phai_bang_0 FROM ledger_entries;
SELECT txn_id FROM ledger_entries GROUP BY 1 HAVING sum(debit) <> sum(credit);
-- Kiểm tra file trước khi tin
sha256sum settlement_20261129.csv && wc -l settlement_20261129.csv`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'payment-reconciliation',
  section: 'capstone',
  order: 927,
  level: 'Middle',
  title: 'Đối soát giao dịch với cổng thanh toán',
  short: 'Đối soát',
  summary:
    'Cuối ngày so 50.000 giao dịch của mình với file của cổng thanh toán: lệch trạng thái, bên này thiếu bên kia thừa, timeout không rõ kết quả; sửa lệch có kiểm soát và ghi sổ kép.',
  code: [
    { name: 'recon', lang: 'go', source: '', variants: RECON, caption: 'Job đối soát: stream CSV, ghép theo mã, phân loại, ghi idempotent' },
    { name: 'recon.sql', lang: 'sql', source: SQL, caption: 'ledger_entries, recon_results, cắt ngày, FULL OUTER JOIN, bút toán điều chỉnh' },
  ],
  inputs: [
    {
      key: 'day',
      label: 'Kịch bản ngày',
      type: 'select',
      options: [
        { value: 'timeout', label: 'Timeout không rõ kết quả' },
        { value: 'webhook', label: 'Webhook bị mất' },
        { value: 'fee', label: 'Lệch phí' },
        { value: 'double', label: 'Trừ tiền trùng' },
        { value: 'clean', label: 'Ngày sạch' },
      ],
    },
    {
      key: 'fix',
      label: 'Cách sửa',
      type: 'select',
      options: [
        { value: 'adjust', label: 'Bút toán điều chỉnh' },
        { value: 'overwrite', label: 'Sửa đè dòng cũ' },
      ],
    },
    {
      key: 'tz',
      label: 'Cắt ngày',
      type: 'select',
      options: [
        { value: 'match', label: 'Theo giờ PSP (UTC+7)' },
        { value: 'mismatch', label: 'created_at::date (UTC)' },
      ],
    },
  ],
  defaults: { day: 'timeout', fix: 'adjust', tz: 'match' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'hw', label: 'Sổ của mình' },
    { tone: 'dns', label: 'Cổng thanh toán (PSP)' },
    { tone: 'ok', label: 'Khớp / bút toán hợp lệ' },
    { tone: 'danger', label: 'Lệch / sửa đè' },
  ],
};

export default lesson;
