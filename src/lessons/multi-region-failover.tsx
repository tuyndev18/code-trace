import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Packet, Stage, Wire } from '../viz/primitives';

/* ================================================================
   Code hiển thị
   ================================================================ */

const CTL: CodeFile['variants'] = {
  go: { file: 'failover.go', source: `// Controller dùng Patroni; fencer tắt A qua control plane độc lập và xác nhận đã tắt.
// Patroni giữ leader key gắn lease, renew/demote; watchdog mode=required. «lease»
func (c *Ctl) Tick(ctx context.Context) error { «health»
    if c.failedProbeCount(3) < 2 { return nil } // 3 điểm đo, mỗi điểm lỗi 3 lần «health»
    loss := c.lossEstimate(ctx, "db-b") // heartbeat + LSN cùng timeline «guard»
    if !loss.Known || !loss.Fresh || loss.UpperSeconds > 5 { return c.page(ctx, "RPO chưa được kiểm chứng") } «guard»
    if err := c.fencer.PowerOffAndVerify(ctx, "db-a"); err != nil { return err } «fence»
    body := strings.NewReader("{\\"candidate\\":\\"db-b\\"}")
    req, err := http.NewRequestWithContext(ctx, "POST", c.patroniURL+"/failover", body) «promote»
    if err != nil { return err }; req.Header.Set("Content-Type", "application/json")
    res, err := c.http.Do(req) // client HTTPS/mTLS tới Patroni «promote»
    if err != nil { return err }; defer res.Body.Close()
    if res.StatusCode != 200 { return fmt.Errorf("Patroni failover HTTP %d", res.StatusCode) }
    if err := c.waitPrimary(ctx, "db-b"); err != nil { return err } // GET /primary = 200 «promote»
    return c.dns.Upsert(ctx, "api.shop.vn", "tokyo-alb", 60)
}
// SAI: ping A lỗi rồi pg_promote(B), chưa chứng minh A ngừng ghi. «naive»
func (a *API) readPool(ctx context.Context, want string) *pgxpool.Pool { «ryw»
    var ok bool // cookie LSN chỉ dùng trong cùng cluster/timeline
    err := a.replica.QueryRow(ctx, "SELECT COALESCE(pg_last_wal_replay_lsn() >= $1::pg_lsn, false)", want).Scan(&ok) «ryw»
    if err == nil && ok { return a.replica }; return a.primary
}
func (a *API) routeWrite(w http.ResponseWriter, r *http.Request, uid int64) { «home»
    home := a.homes.Get(uid)
    if home != a.region { a.forward(w, r, home); return }
    a.handleWrite(w, r, a.epoch()) // backend xác minh epoch; cache home không là fencing «home,fence»
}
` },
  node: { file: 'failover.ts', source: `// Controller dùng Patroni; fencer tắt A qua control plane độc lập và xác nhận đã tắt.
// Patroni giữ leader key gắn lease, renew/demote; watchdog mode=required. «lease»
export async function tick(c: Ctl) { «health»
  if (c.probes.filter(p => p.failedLast(3)).length < 2) return; «health»
  const loss = await c.lossEstimate("db-b"); // heartbeat + LSN cùng timeline «guard»
  if (!loss.known || !loss.fresh || loss.upperSeconds > 5) return c.page("RPO chưa được kiểm chứng"); «guard»
  await c.fencer.powerOffAndVerify("db-a"); // không xác minh được thì ném lỗi «fence»
  const res = await c.patroni.fetch("/failover", { «promote»
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ candidate: "db-b" }), signal: AbortSignal.timeout(60_000)
  }); // client HTTPS/mTLS, không expose Patroni API ra Internet
  if (res.status !== 200) throw new Error("Patroni failover HTTP " + res.status);
  await c.waitPrimary("db-b"); // GET /primary = 200, đã giữ leader lock «promote»
  await c.dns.upsert("api.shop.vn", "tokyo-alb", 60);
}
// SAI: ping lỗi rồi pg_promote(B), chưa chứng minh A ngừng ghi. «naive»
export async function readPool(a: Api, req: Request) { «ryw»
  const want = lsnFromCookie(req); // chỉ so trong cùng cluster/timeline «ryw»
  const { rows } = await a.replica.query("SELECT COALESCE(pg_last_wal_replay_lsn() >= $1::pg_lsn, false) AS ok", [want]); «ryw»
  return rows[0].ok ? a.replica : a.primary; // không so chuỗi LSN bằng >= trong JS «ryw»
}
export async function routeWrite(a: Api, req: Request, uid: bigint) { «home»
  const home = await a.homes.get(uid);
  if (home !== a.region) return a.forward(req, home);
  return a.handleWrite(req, a.epoch()); // backend xác minh epoch; cache home không là fencing «home,fence»
}
` },
  java: { file: 'FailoverController.java', source: `// RestClient đã cấu hình HTTPS/mTLS tới Patroni.
// Patroni giữ leader key gắn lease, renew/demote; watchdog mode=required. «lease»
@Scheduled(fixedRate = 10_000)
void tick() { «health»
  if (probes.stream().filter(p -> p.failedLast(3)).count() < 2) return; «health»
  var loss = lossEstimate("db-b"); // heartbeat + LSN cùng timeline «guard»
  if (!loss.known() || !loss.fresh() || loss.upperSeconds() > 5) { pager.page("RPO chưa kiểm chứng"); return; } «guard»
  fencer.powerOffAndVerify("db-a"); // control plane độc lập; lỗi thì dừng «fence»
  var result = patroni.post().uri("/failover").body(Map.of("candidate", "db-b")) «promote»
      .retrieve().toBodilessEntity();
  if (result.getStatusCode().value() != 200) throw new IllegalStateException("failover chưa xong");
  waitPrimary("db-b"); // GET /primary = 200 sau khi Patroni giữ leader lock «promote»
  dns.upsert("api.shop.vn", "tokyo-alb", 60);
}
// SAI: ping lỗi rồi promote, chưa xác minh primary cũ đã bị rào. «naive»
JdbcTemplate readJdbc(HttpServletRequest req) { «ryw»
  String want = lsnFromCookie(req); // cùng cluster/timeline «ryw»
  Boolean ok = replica.queryForObject("SELECT COALESCE(pg_last_wal_replay_lsn() >= ?::pg_lsn, false)", Boolean.class, want); «ryw»
  return Boolean.TRUE.equals(ok) ? replica : primary;
}
ResponseEntity<?> routeWrite(HttpServletRequest req, long uid) { «home»
  String home = homes.get(uid);
  if (!home.equals(region)) return forward(req, home);
  return handleWrite(req, epoch()); // backend phải xác minh epoch hiện hành «home,fence»
}
` },
  csharp: { file: 'FailoverController.cs', source: `// HttpClient patroni đã cấu hình HTTPS/mTLS.
// Patroni giữ leader key gắn lease, renew/demote; watchdog mode=required. «lease»
async Task Tick() «health»
{
    if (probes.Count(p => p.FailedLast(3)) < 2) return; «health»
    var loss = await LossEstimate("db-b"); // heartbeat + LSN cùng timeline «guard»
    if (!loss.Known || !loss.Fresh || loss.UpperSeconds > 5) { await pager.Page("RPO chưa kiểm chứng"); return; } «guard»
    await fencer.PowerOffAndVerify("db-a"); // control plane độc lập, lỗi thì dừng «fence»
    using var res = await patroni.PostAsJsonAsync("/failover", new { candidate = "db-b" }); «promote»
    if (res.StatusCode != HttpStatusCode.OK) throw new InvalidOperationException("failover chưa xong");
    await WaitPrimary("db-b"); // GET /primary = 200, leader lock đã được giữ «promote»
    await dns.Upsert("api.shop.vn", "tokyo-alb", ttl: 60);
}
// SAI: ping lỗi rồi promote, chưa xác minh primary cũ đã bị rào. «naive»
async Task<NpgsqlDataSource> ReadPool(HttpRequest req) «ryw»
{
    var want = LsnFromCookie(req); // cùng cluster/timeline «ryw»
    var ok = await replica.ExecuteScalarAsync<bool>("SELECT COALESCE(pg_last_wal_replay_lsn() >= @w::pg_lsn, false)", new { w = want }); «ryw»
    return ok ? replica : primary;
}
async Task<IResult> RouteWrite(HttpRequest req, long uid) «home»
{
    var home = await homes.Get(uid);
    if (home != region) return await Forward(req, home);
    return await HandleWrite(req, Epoch()); // backend xác minh epoch hiện hành «home,fence»
}
` },
  rust: { file: 'failover.rs', source: `// reqwest client dùng HTTPS/mTLS tới Patroni.
// Patroni giữ leader key gắn lease, renew/demote; watchdog mode=required. «lease»
async fn tick(c: &Ctl) -> anyhow::Result<()> { «health»
    if c.probes.iter().filter(|p| p.failed_last(3)).count() < 2 { return Ok(()); } «health»
    let loss = c.loss_estimate("db-b").await?; // heartbeat + LSN cùng timeline «guard»
    if !loss.known || !loss.fresh || loss.upper_seconds > 5.0 { return c.page("RPO chưa kiểm chứng").await; } «guard»
    c.fencer.power_off_and_verify("db-a").await?; // control plane độc lập, lỗi thì dừng «fence»
    let res = c.http.post(format!("{}/failover", c.patroni_url)) «promote»
        .json(&serde_json::json!({"candidate": "db-b"})).send().await?;
    anyhow::ensure!(res.status() == reqwest::StatusCode::OK, "failover chưa xong");
    c.wait_primary("db-b").await?; // GET /primary = 200, leader lock đã được giữ «promote»
    c.dns.upsert("api.shop.vn", "tokyo-alb", 60).await
}
// SAI: ping lỗi rồi promote, chưa xác minh primary cũ đã bị rào. «naive»
async fn read_pool<'a>(a: &'a Api, want: &str) -> &'a PgPool { «ryw»
    let ok: bool = sqlx::query_scalar("SELECT COALESCE(pg_last_wal_replay_lsn() >= $1::pg_lsn, false)") «ryw»
        .bind(want).fetch_one(&a.replica).await.unwrap_or(false); // cùng cluster/timeline «ryw»
    if ok { &a.replica } else { &a.primary }
}
async fn route_write(a: &Api, req: Request, uid: i64) -> Response { «home»
    let home = a.homes.get(uid).await;
    if home != a.region { return a.forward(req, home).await; }
    a.handle_write(req, a.epoch()).await // backend xác minh epoch hiện hành «home,fence»
}
` },
};

const SQL = `-- failover.sql (PostgreSQL 16). A = Singapore (primary), B = Tokyo (standby)
-- (1) Ở A: standby trong cùng region (khác AZ) là đồng bộ; Tokyo KHÔNG có tên ở đây → async
ALTER SYSTEM SET synchronous_standby_names = 'ANY 1 (sg_az_b, sg_az_c)';
ALTER SYSTEM SET synchronous_commit = 'on';
SELECT pg_reload_conf();

-- (2) Đo lag tại A: thời gian và số byte WAL Tokyo còn thiếu
SELECT application_name, sync_state, replay_lag,
       pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS bytes_behind
  FROM pg_stat_replication;

-- (3) Đo tại B: tuổi giao dịch replay cuối; KHÔNG tự nó là RPO/replication lag
SELECT now() - pg_last_xact_replay_timestamp() AS last_replayed_xact_age,
       pg_last_wal_replay_lsn() AS replayed;

-- (4) Chỉ giảm tác hại: default read-only không phải hard fencing (session có thể đổi lại)
ALTER SYSTEM SET default_transaction_read_only = on;
SELECT pg_reload_conf();
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
 WHERE backend_type = 'client backend' AND pid <> pg_backend_pid();

-- (5) Chỉ chạy qua HA manager sau khi xác nhận A đã ngừng ghi; hết lease chưa đủ
SELECT pg_promote(wait => true, wait_seconds => 60);
SELECT timeline_id FROM pg_control_checkpoint();   -- timeline mới, vd 8

-- (6) Read-your-writes: replica đã có lần ghi của mình chưa?
SELECT pg_last_wal_replay_lsn() >= $1::pg_lsn AS caught_up;

-- (7) Active-active theo home region
CREATE TABLE user_home (
  user_id  bigint PRIMARY KEY,
  region   text   NOT NULL CHECK (region IN ('sg', 'tokyo')),
  epoch    bigint NOT NULL,           -- đổi home = tăng epoch, như failover thu nhỏ
  moved_at timestamptz
);

-- (8) Failback có kế hoạch: tạm cho A (giờ là replica) đồng bộ để RPO = 0
ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 (sg_1)';
SELECT pg_reload_conf();
SELECT application_name, sync_state FROM pg_stat_replication;  -- chờ 'sync'
-- dừng ghi ~5 s, promote A, đổi DNS, rồi trả về async

-- (9) Đưa A cũ về làm replica của B (shell, chạy trên A, khi Postgres A đã dừng):
--   cp -a /var/lib/postgresql/16/main/pg_wal /backup/a-tail   -- giữ đuôi WAL để đối soát
--   pg_rewind --target-pgdata=/var/lib/postgresql/16/main --source-server='host=db-b user=rewind'
`;

const SRC: Record<string, string> = { 'failover.sql': SQL };

function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const find = (n: string, from = 0) => {
    const i = lines.findIndex((l, kk) => kk >= from && l.includes(n));
    if (i < 0) throw new Error(`${file}: không thấy "${n}"`);
    return i + 1;
  };
  const parts = needles.map((n) => {
    if (!n.includes('..')) return String(find(n));
    const [a, b] = n.split('..');
    const x = find(a);
    return `${x}-${find(b, x - 1)}`;
  });
  return `${file}:${parts.join(',')}`;
}

/* ================================================================
   Số liệu (tính thật)
   ================================================================ */

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const dur = (s: number) => (s < 300 ? `${Math.round(s)} s` : s < 7200 ? `${Math.round(s / 60)} phút` : `${dec(s / 3600)} giờ`);

const E = (() => {
  const dau = 20e6;
  const readPeak = 150_000;
  const writePeak = 12_000;
  const writeAvg = 4_000;
  const orderPeak = 80;
  const orderAvg = 25;
  const orderUsd = 25;
  const walKB = 2;
  const walMBs = (writePeak * walKB) / 1000;
  const walMbps = walMBs * 8;
  const crossGBday = (writeAvg * walKB * 86_400) / 1e6;
  const crossUsd = crossGBday * 30 * 0.09;
  const dbTB = 2;
  const restoreS = (dbTB * 1e12) / 250e6;
  const naiveRtoS = restoreS + 1.5 * 3600;
  const rtt = 70;
  const lagN = 0.8;
  const lagSpike = 30;
  const perApi = 2_500;
  const apiPerRegion = Math.ceil(readPeak / perApi);
  const rpoBudget = 5;
  const backupLossOrders = orderAvg * 86_400;
  const outageHours = 4;
  const outageUsd = orderAvg * 3600 * outageHours * orderUsd;
  const ttl = 60;
  return {
    dau, readPeak, writePeak, writeAvg, orderPeak, orderAvg, orderUsd, walKB, walMBs, walMbps, crossGBday, crossUsd, dbTB, restoreS,
    naiveRtoS, rtt, lagN, lagSpike, perApi, apiPerRegion, rpoBudget, backupLossOrders, outageHours, outageUsd, ttl,
  };
})();

const EST_ROWS = [
  { what: 'Đọc', calc: '20 triệu DAU, đỉnh 20:00', val: `${fmt(E.readPeak)}/s`, so: '60% từ VN (gần Singapore), 40% từ Nhật/Hàn' },
  { what: 'Ghi', calc: 'giỏ, đơn, tồn kho, phiên', val: `${fmt(E.writePeak)}/s đỉnh`, so: `Trong đó ~${E.orderPeak} đơn/s; TB ${fmt(E.writeAvg)} ghi/s` },
  { what: 'WAL sang region kia', calc: `${fmt(E.writePeak)} × ${E.walKB} KB`, val: `${E.walMBs} MB/s ≈ ${E.walMbps} Mbps`, so: 'Một đường cross-region thường cũng đủ' },
  { what: 'Phí truyền liên region', calc: `${fmt(E.writeAvg)} × ${E.walKB} KB × 86.400 × 30 × $0,09/GB`, val: `≈ $${fmt(E.crossUsd)}/tháng`, so: 'Rẻ so với một giờ sập' },
  { what: 'Mất nếu A chết', calc: `lag ${dec(E.lagN)} s × ${fmt(E.writePeak)} ghi/s`, val: `≈ ${fmt(E.lagN * E.writePeak)} ghi`, so: `≈ ${fmt(E.lagN * E.orderPeak)} đơn: RPO = lag, không phải 0` },
  { what: 'Ghi đồng bộ sang Tokyo', calc: `RTT SG ↔ Tokyo ≈ ${E.rtt} ms`, val: `commit 5 → ${5 + E.rtt} ms`, so: 'Checkout có 4 commit: +280 ms. Không chịu được' },
  { what: 'API mỗi region', calc: `${fmt(E.readPeak)} ÷ ${fmt(E.perApi)}/instance`, val: `${E.apiPerRegion} instance`, so: 'Region còn lại phải gánh 100%: không phải 50%' },
];

/* ================================================================
   Mô hình
   ================================================================ */

type Topo = 'passive' | 'home' | 'lww' | 'crdt';
type Fo = 'auto' | 'manual' | 'nofence';
type Fault = 'region' | 'partition';
type View = 'req' | 'est' | 'naive' | 'geo' | 'conf' | 'drill' | 'cost' | 'pv';
type Ws = 'ok' | 'fly' | 'lost' | 'stuck' | 'div' | 'new' | 'local';

interface Stat {
  v: string;
  tone: Tone;
}
interface Reg {
  role: string;
  tone: Tone;
  dead: boolean;
  lines: [string, string, Tone][];
  wal: [string, string, Ws][];
}
interface Panel {
  title: string;
  rows: [string, string, Tone][];
  foot: string;
  tone: Tone;
}
interface S {
  phase: number;
  view: View;
  req: number;
  est: number;
  naive: number;
  shown: string[];
  a: Reg;
  b: Reg;
  dns: Stat;
  routeA: Tone | null;
  routeB: Tone | null;
  wit: Stat;
  link: { v: string; tone: Tone; cut: boolean };
  panel: Panel | null;
  conf: number;
  drill: number;
  cost: number;
  tiles: { lag: Stat; rpo: Stat; rto: Stat; err: Stat; prim: Stat };
  status: Stat;
}

const st = (v: string, tone: Tone = 'muted'): Stat => ({ v, tone });
const PHASES = ['Yêu cầu', 'Ước lượng', 'Ngây thơ', 'Kiến trúc', 'Mô hình ghi', 'Sự cố', 'Sau failover', 'Chi phí'];

const TOPO_NAME: Record<Topo, string> = {
  passive: 'Active-passive, replication async',
  home: 'Active-active, mỗi user một home region',
  lww: 'Active-active, ghi mọi nơi + last-write-wins',
  crdt: 'Active-active, ghi mọi nơi + CRDT',
};
const FO_NAME: Record<Fo, string> = {
  auto: 'Tự động, fencing đã xác minh',
  manual: 'Người quyết (on-call bấm nút)',
  nofence: 'Tự động, không fencing',
};
const parseTopo = (v: unknown): Topo => (v === 'home' || v === 'lww' || v === 'crdt' ? v : 'passive');
const parseFo = (v: unknown): Fo => (v === 'manual' || v === 'nofence' ? v : 'auto');
const parseFault = (v: unknown): Fault => (v === 'partition' ? v : 'region');

/** Kết quả của một tổ hợp lựa chọn khi sự cố xảy ra. */
function outcome(topo: Topo, fo: Fo, fault: Fault, spike: boolean) {
  const lag = spike ? E.lagSpike : E.lagN;
  const aa = topo === 'lww' || topo === 'crdt';
  const share = topo === 'passive' ? 1 : 0.5;
  const part = fault === 'partition';
  const noFo = part && !aa && fo === 'manual';
  const guard = spike && !aa && fo !== 'manual' && !noFo;
  const human = (fo === 'manual' || guard) && !aa;
  const parts: [string, number, string][] = [['Phát hiện', 30, '3 điểm đo × 3 lần × 10 s']];
  if (!aa && !noFo) {
    if (fo === 'auto') parts.push(['Rào A đã xác minh', 12, 'minh hoạ: watchdog/STONITH xác nhận A dừng']);
    if (fo === 'manual') parts.push(['Rào A (người)', 60, 'chặn SG, tắt DB A']);
    parts.push(['Quyết định', human ? 900 : 0, human ? (guard ? 'lag > 5 s: gọi người' : 'page, bridge, đồng ý') : 'controller tự quyết']);
    parts.push(['Promote B', 20, 'pg_promote + pool']);
  }
  if (noFo) parts.push(['Quyết định', 900, 'A còn phục vụ: giữ nguyên']);
  if (!noFo) parts.push(['Đổi DNS', E.ttl, `TTL ${E.ttl} s`]);
  const rto = noFo ? 0 : parts.reduce((x, p) => x + p[1], 0);
  // Ghi đã commit ở A mà B chưa có
  const demoteS = part && fo === 'auto' && !aa ? 10 : 0;
  const tailS = noFo ? 0 : lag + demoteS;
  const lost = aa ? 0 : Math.round(E.writePeak * share * tailS);
  const stuck = aa ? Math.round(E.writePeak * 0.6 * (part ? 90 : lag)) : 0;
  const lostOrders = aa ? 0 : Math.round(E.orderPeak * share * tailS);
  // Split-brain: chỉ khi A còn sống, không có fencing, và đã promote B
  const splitS = 0.4 * 60 + 0.1 * 240;
  const split = part && fo === 'nofence' && !aa ? Math.round(E.writePeak * splitS) : 0;
  const usersHit = aa ? '60% user (đang vào A)' : topo === 'home' ? '50% user (home = sg)' : '100% user';
  return { lag, aa, share, part, noFo, guard, human, parts, rto, demoteS, lost, stuck, lostOrders, split, usersHit };
}

/* --- Trạng thái region --- */
const WAL_A: [string, string, Ws][] = [
  ['9A3D', 'đơn #880', 'ok'],
  ['9A3E', 'giỏ u42', 'ok'],
  ['9A3F', 'đơn #881', 'fly'],
  ['9A40', 'tồn kho −1', 'fly'],
];
const WAL_B: [string, string, Ws][] = [
  ['9A3D', 'đơn #880', 'ok'],
  ['9A3E', 'giỏ u42', 'ok'],
];

function regA(topo: Topo, spike: boolean): Reg {
  const lsn = spike ? 'LSN 0/9A40 · +30 s' : 'LSN 0/9A40';
  if (topo === 'passive')
    return {
      role: 'PRIMARY · epoch 7',
      tone: 'app',
      dead: false,
      lines: [
        ['API', `×${E.apiPerRegion} · mọi lần ghi`, 'app'],
        ['Postgres', `primary · ${lsn}`, 'app'],
        ['AZ khác', 'standby sync ×2', 'ok'],
        ['Kafka, Redis', 'chạy · cache nóng', 'muted'],
      ],
      wal: WAL_A.map((w) => [...w]),
    };
  if (topo === 'home')
    return {
      role: 'PRIMARY cho user home = sg',
      tone: 'app',
      dead: false,
      lines: [
        ['API', `×${E.apiPerRegion} · forward nếu khác home`, 'app'],
        ['Postgres', `primary (sg) · ${lsn}`, 'app'],
        ['Bản sao', 'replica của tokyo', 'net'],
        ['Kafka, Redis', 'chạy · cache nóng', 'muted'],
      ],
      wal: WAL_A.map((w) => [...w]),
    };
  return {
    role: 'GHI + ĐỌC',
    tone: 'app',
    dead: false,
    lines: [
      ['API', `×${E.apiPerRegion} · 60% traffic`, 'app'],
      ['Store', topo === 'lww' ? 'Cassandra · LWW theo ts' : 'Riak/Redis CRDT', 'app'],
      ['Đồng bộ', 'hai chiều, async', 'net'],
      ['Kafka, Redis', 'chạy · cache nóng', 'muted'],
    ],
    wal: WAL_A.map((w) => [w[0], w[1], w[2] === 'ok' ? 'ok' : 'fly'] as [string, string, Ws]),
  };
}

function regB(topo: Topo): Reg {
  if (topo === 'passive')
    return {
      role: 'STANDBY · chỉ đọc',
      tone: 'net',
      dead: false,
      lines: [
        ['API', `×${E.apiPerRegion} · đọc gần, ghi → A`, 'net'],
        ['Postgres', 'replica · LSN 0/9A3E', 'net'],
        ['Nguồn', 'WAL async từ A', 'net'],
        ['Kafka, Redis', 'MirrorMaker · cache ấm', 'muted'],
      ],
      wal: WAL_B.map((w) => [...w]),
    };
  if (topo === 'home')
    return {
      role: 'PRIMARY cho user home = tokyo',
      tone: 'app',
      dead: false,
      lines: [
        ['API', `×${E.apiPerRegion} · forward nếu khác home`, 'app'],
        ['Postgres', 'primary (tokyo)', 'app'],
        ['Bản sao', 'replica của sg · 0/9A3E', 'net'],
        ['Kafka, Redis', 'chạy · cache nóng', 'muted'],
      ],
      wal: WAL_B.map((w) => [...w]),
    };
  return {
    role: 'GHI + ĐỌC',
    tone: 'app',
    dead: false,
    lines: [
      ['API', `×${E.apiPerRegion} · 40% traffic`, 'app'],
      ['Store', topo === 'lww' ? 'Cassandra · LWW theo ts' : 'Riak/Redis CRDT', 'app'],
      ['Đồng bộ', 'hai chiều, async', 'net'],
      ['Kafka, Redis', 'chạy · cache nóng', 'muted'],
    ],
    wal: [...WAL_B.map((w) => [...w] as [string, string, Ws]), ['T-11', 'giỏ u77', 'local']],
  };
}

const deadReg = (wal: [string, string, Ws][]): Reg => ({
  role: 'MẤT ĐIỆN',
  tone: 'danger',
  dead: true,
  lines: [
    ['API', '— không phản hồi', 'danger'],
    ['Postgres', '— (đĩa còn, máy tắt)', 'danger'],
    ['AZ khác', '— cả 3 AZ', 'danger'],
    ['Kafka, Redis', '—', 'danger'],
  ],
  wal,
});

/* --- Đi sâu: mô hình ghi --- */
type CRow = [string, string, string, string, Tone];
interface CStage {
  title: string;
  note: ReactNode;
  log: string;
  rows: CRow[];
  code: string;
  tone: Tone;
}

const CONF: Record<Topo, { head: string; verdict: string; stages: CStage[] }> = {
  passive: {
    head: 'Active-passive: chỉ A nhận ghi, B là bản sao đọc được',
    verdict: 'Đơn giản, không xung đột. Trả giá: RPO = lag, ghi từ xa +70 ms, B gần như ngồi chơi.',
    stages: [
      {
        title: 'Active-passive: mọi lần ghi về A, B chỉ đọc',
        note: (
          <>
            <p>
              Mọi lần ghi đi về primary ở Singapore. Trong region, commit chờ một standby ở AZ khác (đồng bộ, ~1 ms). Tokyo nhận WAL{' '}
              <b>bất đồng bộ</b>: A không chờ.
            </p>
            <p>B phục vụ đọc cho khách Nhật/Hàn từ replica gần. Đọc nhanh, nhưng có thể cũ tới {dec(E.lagN)} s.</p>
          </>
        ),
        log: 'ghi → A (sync trong region) · Tokyo async',
        rows: [
          ['20:00:00,000', 'u42 đặt đơn #881 · commit 5 ms', '—', 'ghi ở A, chờ AZ-b', 'app'],
          ['20:00:00,010', '—', 'khách Nhật đọc tồn kho local', 'đọc gần, cũ ≤ 0,8 s', 'ok'],
        ],
        code: at('failover.sql', '(1) Ở A..pg_reload_conf()'),
        tone: 'app',
      },
      {
        title: `Khách ở Tokyo ghi: mỗi commit +${E.rtt} ms`,
        note: (
          <>
            <p>
              Khách ở Nhật bấm "Đặt hàng": API ở Tokyo phải gửi lần ghi về Singapore. Mỗi lượt +{E.rtt} ms RTT. Checkout có ~4 lần ghi tuần tự
              → chậm thêm ~280 ms nếu không gom lại.
            </p>
            <p>Cách giảm: gom các bước checkout thành một request tới A, để A làm 4 lần ghi ở gần DB.</p>
          </>
        ),
        log: `ghi từ Tokyo → A: +${E.rtt} ms mỗi lượt`,
        rows: [['20:00:01,000', 'nhận ghi forward, commit', 'API Tokyo forward → A', `+${E.rtt} ms mỗi lượt`, 'kernel']],
        code: at('failover.sql', '(2) Đo lag..FROM pg_stat_replication'),
        tone: 'kernel',
      },
      {
        title: 'Đọc ngay sau khi ghi ở replica: "đơn của tôi đâu?"',
        note: (
          <>
            <p>
              u42 đặt đơn ở A, rồi trang "Đơn của tôi" đọc từ replica B (vì u42 đang ở Nhật). Replica trễ {dec(E.lagN)} s → danh sách trống. Khách
              bấm đặt lại: đơn trùng.
            </p>
            <p>
              Sửa: cookie mang <b>LSN của lần ghi cuối</b>. Replica chưa replay tới LSN đó thì đọc từ primary (hoặc chờ tối đa 200 ms).
            </p>
          </>
        ),
        log: 'read-your-writes: cookie LSN, replica chưa tới thì đọc primary',
        rows: [
          ['20:00:00,300', '—', 'u42 mở "Đơn của tôi" → trống', 'lag: thiếu đơn #881', 'danger'],
          ['20:00:00,300', 'đọc từ A (cookie 0/9A3F)', 'replica mới tới 0/9A3E', 'đúng, đổi lại +70 ms', 'ok'],
        ],
        code: 'ctl:@ryw',
        tone: 'danger',
      },
      {
        title: `Sync sang Tokyo? RPO = 0 nhưng mỗi commit +${E.rtt} ms`,
        note: (
          <>
            <p>
              Đồng bộ sang Tokyo cho RPO = 0, nhưng mọi commit chờ {E.rtt} ms, và khi đường biển chập chờn thì <b>A đứng theo</b>: sự cố mạng
              biến thành sự cố ghi.
            </p>
            <p>
              Một lựa chọn là đồng bộ trong region, async giữa region cho dữ liệu chấp nhận mất một đuôi. RPO 0 cho sổ cái đòi hỏi đường ghi
              bền vững phù hợp; đối soát PSP chỉ giúp phát hiện và dựng lại phần PSP biết, không khôi phục mọi thay đổi nội bộ.
            </p>
          </>
        ),
        log: 'sync trong region, async giữa region',
        rows: [['so sánh', 'async: commit 5 ms', 'sync: commit 75 ms, Tokyo chậm → A đứng', 'chọn: sync AZ + async region', 'dns']],
        code: at('failover.sql', '(3) Đo tại B..pg_last_wal_replay_lsn() AS replayed'),
        tone: 'dns',
      },
    ],
  },
  lww: {
    head: 'Active-active + last-write-wins: ghi ở đâu cũng được, ts lớn hơn thắng',
    verdict: 'Không bao giờ từ chối ghi, nhưng mất cập nhật lặng lẽ. Chỉ hợp với dữ liệu ghi đè được: hồ sơ, cài đặt.',
    stages: [
      {
        title: 'Active-active LWW: cả hai region nhận ghi',
        note: (
          <>
            <p>
              Mỗi region ghi local (5 ms), rồi đồng bộ hai chiều bất đồng bộ (vd Cassandra multi-DC, DynamoDB global tables). Khi cùng một khoá bị
              sửa ở hai nơi, bản có <b>timestamp lớn hơn</b> thắng.
            </p>
            <p>u42 dùng điện thoại (vào A) và laptop qua VPN Nhật (vào B), cùng sửa giỏ trong 20 ms.</p>
          </>
        ),
        log: 'ghi local ở cả A và B · đồng bộ hai chiều async',
        rows: [
          ['20:00:00,000', 'u42 thêm "Áo" → giỏ {Áo}', '—', 'ghi local A', 'app'],
          ['20:00:00,020', '—', 'u42 thêm "Giày" → giỏ {Giày}', 'ghi local B', 'app'],
        ],
        code: 'ctl:@home',
        tone: 'app',
      },
      {
        title: 'Đồng bộ xong: "Áo" biến mất, không ai báo lỗi',
        note: (
          <>
            <p>
              Mỗi bên ghi đè <b>cả giá trị giỏ</b>. Sau 0,8 s hai region trao đổi bản ghi: ts của {'{Giày}'} lớn hơn → cả hai nơi hội tụ về {'{Giày}'}.
            </p>
            <p>Hội tụ thì có, nhưng một lần ghi đã được trả 200 OK bị vứt. Không log, không lỗi.</p>
          </>
        ),
        log: 'LWW: {Giày} thắng, "Áo" mất lặng lẽ',
        rows: [['20:00:00,800', 'nhận {Giày} ts …,020', 'nhận {Áo} ts …,000', 'LWW → {Giày}: mất "Áo"', 'danger']],
        code: 'ctl:@home',
        tone: 'danger',
      },
      {
        title: 'Lệch đồng hồ 50 ms: bản ghi CŨ thắng',
        note: (
          <>
            <p>
              LWW dựa vào đồng hồ. Đồng hồ máy B chậm 50 ms → ts của "Giày" thành …,970 của giây trước. Giờ "Áo" (ghi trước) lại "mới hơn".
            </p>
            <p>NTP giữ lệch ở mức ms, không phải 0. LWW không cho biết bên nào thật sự sau, chỉ chọn một bên một cách nhất quán.</p>
          </>
        ),
        log: 'đồng hồ B chậm 50 ms → bản ghi trước thắng',
        rows: [['đồng hồ B −50 ms', 'ts("Áo") = …,000', 'ts("Giày") = …,970 (giây trước)', '"Áo" thắng dù ghi trước', 'danger']],
        code: 'ctl:@home',
        tone: 'danger',
      },
      {
        title: 'Số dư ví: LWW không giữ được bất biến',
        note: (
          <>
            <p>
              Ví u42 có 150. Hai đơn 100 đặt cùng lúc ở hai region: mỗi nơi đọc 150, trừ còn 50, commit. LWW → số dư 50, nhưng đã chi 200.
            </p>
            <p>Bất biến "số dư ≥ 0", "tồn kho ≥ 0" cần một nơi quyết định duy nhất. LWW chỉ dùng cho dữ liệu ghi đè được.</p>
          </>
        ),
        log: 'ví 150, hai lần trừ 100 → LWW = 50, thực chi 200',
        rows: [['ví u42 = 150', 'trừ 100 → 50', 'trừ 100 → 50', 'LWW = 50, đã chi 200', 'danger']],
        code: 'ctl:@home',
        tone: 'danger',
      },
    ],
  },
  crdt: {
    head: 'Active-active + CRDT: kiểu dữ liệu tự gộp được',
    verdict: 'Hội tụ mà không mất ghi, nhưng không giữ được bất biến (số dư ≥ 0, tồn kho). Hợp cho giỏ hàng, like, trạng thái online.',
    stages: [
      {
        title: 'Active-active CRDT: giỏ hàng là OR-Set',
        note: (
          <>
            <p>
              Thay vì ghi đè cả giỏ, mỗi region ghi <b>thao tác</b> "thêm Áo (tag a1)", "thêm Giày (tag b1)". Giỏ là OR-Set: phép gộp giao hoán,
              kết hợp, lũy đẳng, nên thứ tự đến không quan trọng.
            </p>
            <p>Cùng cảnh: u42 sửa giỏ ở hai region trong 20 ms.</p>
          </>
        ),
        log: 'giỏ = OR-Set; mỗi region ghi thao tác local',
        rows: [
          ['20:00:00,000', 'add("Áo", a1)', '—', 'ghi local A', 'app'],
          ['20:00:00,020', '—', 'add("Giày", b1)', 'ghi local B', 'app'],
        ],
        code: 'ctl:@home',
        tone: 'app',
      },
      {
        title: 'Gộp: cả hai nơi thành {Áo, Giày}',
        note: (
          <>
            <p>Sau đồng bộ, mỗi nơi áp thao tác của bên kia. Kết quả như nhau ở cả hai: {'{Áo, Giày}'}. Không cần đồng hồ, không mất gì.</p>
          </>
        ),
        log: 'merge → {Áo, Giày} ở cả hai region',
        rows: [['20:00:00,800', 'merge', 'merge', '{Áo, Giày} ở cả hai', 'ok']],
        code: 'ctl:@home',
        tone: 'ok',
      },
      {
        title: 'Xoá và thêm cùng lúc: "add thắng"',
        note: (
          <>
            <p>
              A xoá "Áo" (xoá tag a1), cùng lúc B thêm lại "Áo" (tag b2). OR-Set chỉ xoá những tag nó đã thấy → b2 sống: giỏ còn "Áo". Đây là
              quy ước, không phải lỗi; với giỏ hàng thì chấp nhận được.
            </p>
          </>
        ),
        log: 'remove(a1) ∥ add(b2) → add thắng',
        rows: [['20:00:05,000', 'remove("Áo": a1)', 'add("Áo", b2)', 'add-wins: còn "Áo"', 'kernel']],
        code: 'ctl:@home',
        tone: 'kernel',
      },
      {
        title: 'Số dư ví: CRDT gộp ra số âm',
        note: (
          <>
            <p>
              Ví là PN-counter 150. Hai region mỗi nơi trừ 100 (mỗi nơi thấy đủ tiền). Gộp: 150 − 100 − 100 = <b>−50</b>. CRDT bảo đảm hội tụ,
              không bảo đảm bất biến.
            </p>
            <p>Bất biến toàn cục cần phối hợp: đưa ví về một home region, hoặc chia trước hạn mức cho từng region (escrow).</p>
          </>
        ),
        log: 'PN-counter: 150 − 100 − 100 = −50',
        rows: [['ví u42 = 150', 'PN −100', 'PN −100', 'gộp = −50: vi phạm ≥ 0', 'danger']],
        code: 'ctl:@home',
        tone: 'danger',
      },
    ],
  },
  home: {
    head: 'Active-active theo home region: mỗi user chỉ ghi ở một nơi',
    verdict: 'Không xung đột, cả hai region đều làm việc, mất một region chỉ ảnh hưởng nửa user. Trả giá: bảng home, saga cho giao dịch chéo, failover theo nhóm.',
    stages: [
      {
        title: 'Home region: user nào ghi ở region đó',
        note: (
          <>
            <p>
              Bảng <code>user_home</code>: u42 ở sg, u77 ở tokyo (gán theo nơi đăng ký). Mỗi region là primary cho user của mình và là replica
              async cho user của region kia. Cả hai region đều làm việc thật.
            </p>
          </>
        ),
        log: 'user_home: mỗi region primary cho nửa số user',
        rows: [
          ['u42 (home sg)', 'ghi local 5 ms', '—', 'một nơi ghi cho u42', 'app'],
          ['u77 (home tokyo)', '—', 'ghi local 5 ms', 'một nơi ghi cho u77', 'app'],
        ],
        code: at('failover.sql', '(7) Active-active..moved_at timestamptz'),
        tone: 'app',
      },
      {
        title: `u42 đi công tác Nhật: forward về home, +${E.rtt} ms`,
        note: (
          <>
            <p>
              Request của u42 vào Tokyo. API tra home = sg → forward lần ghi về Singapore. Chậm thêm {E.rtt} ms, nhưng không bao giờ có hai nơi
              cùng ghi một user. Đọc vẫn có thể phục vụ local (với cookie LSN như bước trước).
            </p>
          </>
        ),
        log: `ghi khác home → forward, +${E.rtt} ms`,
        rows: [['u42 đang ở Nhật', 'nhận forward, commit', 'tra home = sg → forward', `+${E.rtt} ms, không xung đột`, 'kernel']],
        code: 'ctl:@home',
        tone: 'kernel',
      },
      {
        title: 'Giao dịch giữa hai user khác home: saga',
        note: (
          <>
            <p>
              u42 (sg) chuyển 100 cho u77 (tokyo): hai DB khác nhau, không có transaction chung. Làm saga: trừ ở sg + ghi outbox, sự kiện sang
              tokyo để cộng; lỗi thì bù lại. Phần lớn thao tác chỉ chạm một user nên chuyện này hiếm.
            </p>
          </>
        ),
        log: 'chuyển chéo region: saga + outbox',
        rows: [['u42 → u77: 100', 'trừ u42 + outbox', 'cộng u77 (từ sự kiện)', 'saga, không có 2PC xuyên region', 'kernel']],
        code: 'ctl:@home',
        tone: 'kernel',
      },
      {
        title: 'Mất region A: chỉ nửa user bị ảnh hưởng',
        note: (
          <>
            <p>
              Region A chết: user home = tokyo không hề biết. User home = sg không ghi được cho tới khi ta <b>dời home</b> của họ sang tokyo, tức
              là một failover thu nhỏ: cũng cần rào A, tăng epoch, và mất phần đuôi chưa sang.
            </p>
          </>
        ),
        log: 'blast radius 50%; dời home = failover theo nhóm user',
        rows: [['region A chết', 'user home = sg: ghi lỗi', 'user home = tokyo: bình thường', 'ảnh hưởng 50%, rồi dời home', 'dns']],
        code: 'ctl:@home',
        tone: 'dns',
      },
    ],
  },
};

/* ================================================================
   build
   ================================================================ */

function build(inputs: Record<string, unknown>) {
  const topo = parseTopo(inputs.topo);
  const fo = parseFo(inputs.failover);
  const fault = parseFault(inputs.fault);
  const spike = inputs.spike === true;
  const O = outcome(topo, fo, fault, spike);
  const aa = O.aa;
  const part = O.part;
  const lagTxt = `${dec(O.lag)} s`;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    naive: 0,
    shown: [],
    a: regA(topo, false),
    b: regB(topo),
    dns: st('—'),
    routeA: null,
    routeB: null,
    wit: st('—'),
    link: { v: '', tone: 'net', cut: false },
    panel: null,
    conf: 0,
    drill: 0,
    cost: 0,
    tiles: { lag: st('—'), rpo: st('—'), rto: st('—'), err: st('—'), prim: st('—') },
    status: st('Đề bài: chạy hai region cho một sàn thương mại điện tử'),
  });
  const s = r.state;
  const say = (v: string, tone: Tone = 'muted') => {
    s.status = { v, tone };
  };

  /* ---------------- 1. Yêu cầu ---------------- */
  r.step({
    title: 'Đề bài: region chính mất điện lúc 20:00 thứ Sáu',
    note: (
      <>
        <p>
          Một sàn thương mại điện tử có {fmt(E.dau / 1e6)} triệu người dùng mỗi ngày ở Việt Nam, Nhật và Hàn. Toàn bộ chạy ở region Singapore
          với 3 AZ. 20:00 thứ Sáu, đang flash sale, <b>cả region</b> mất điện vì sự cố làm mát. Câu hỏi: hệ thống đứng bao lâu và mất bao
          nhiêu đơn?
        </p>
        <p>
          Bạn đang xem: mô hình = <b>{TOPO_NAME[topo]}</b>, failover = <b>{FO_NAME[fo]}</b>, sự cố ={' '}
          <b>{part ? 'chỉ đứt mạng giữa hai region (A vẫn sống)' : 'region A chết hẳn'}</b>
          {spike ? ', lag replication đang vọt lên 30 s' : ''}.
        </p>
      </>
    ),
    log: log.app('đề bài: hai region, failover khi một region chết'),
  });

  r.step(
    {
      title: 'Yêu cầu và SLO: RPO ≤ 5 s, RTO ≤ 5 phút',
      note: (
        <>
          <p>
            <b>RPO</b> (Recovery Point Objective): được phép mất tối đa bao nhiêu dữ liệu, đo bằng thời gian. <b>RTO</b> (Recovery Time
            Objective): được phép đứng bao lâu tới khi phục vụ lại.
          </p>
          <p>
            Mục tiêu: sẵn sàng 99,95% (~22 phút/tháng), RTO ≤ 5 phút khi mất cả region, RPO ≤ {E.rpoBudget} s cho đơn hàng, đọc p99 ≤ 200 ms ở cả
            VN và Nhật. Tiền thanh toán cần nguồn bền vững độc lập hoặc replication đồng bộ; đối soát PSP là cơ chế phát hiện/khôi phục sau đó, không làm RPO thành 0.
          </p>
        </>
      ),
      log: log.app(`SLO: 99,95% · RTO ≤ 5 phút · RPO ≤ ${E.rpoBudget} s`),
    },
    () => {
      s.req = 2;
      say('RPO = mất bao nhiêu, RTO = đứng bao lâu: hai con số phải nói ra trước khi vẽ', 'app');
    },
  );

  /* ---------------- 2. Ước lượng ---------------- */
  r.step(
    {
      title: `Tải: ${fmt(E.readPeak)} đọc/s, ${fmt(E.writePeak)} ghi/s lúc đỉnh`,
      note: (
        <>
          <p>
            Đọc chiếm phần lớn: trang sản phẩm, tìm kiếm. Ghi gồm giỏ, đơn, tồn kho, phiên: {fmt(E.writePeak)}/s lúc đỉnh, trong đó khoảng{' '}
            {E.orderPeak} đơn/s. 40% người dùng ở Nhật/Hàn, cách Singapore ~{E.rtt} ms.
          </p>
        </>
      ),
      log: log.app(`${fmt(E.readPeak)} đọc/s · ${fmt(E.writePeak)} ghi/s · ${E.orderPeak} đơn/s`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 2;
    },
  );

  r.step(
    {
      title: `WAL sang Tokyo ${E.walMBs} MB/s; lag ${dec(E.lagN)} s = ${fmt(E.lagN * E.writePeak)} lần ghi`,
      note: (
        <>
          <p>
            Mỗi lần ghi sinh ~{E.walKB} KB WAL → {E.walMBs} MB/s lúc đỉnh, phí truyền ~${fmt(E.crossUsd)}/tháng. Rẻ. Nhưng replication bất đồng
            bộ luôn trễ một chút: lag {dec(E.lagN)} s nghĩa là nếu A chết ngay bây giờ, <b>{fmt(E.lagN * E.writePeak)} lần ghi</b> (~
            {fmt(E.lagN * E.orderPeak)} đơn) chưa kịp sang.
          </p>
          <p>
            Ghi đồng bộ sang Tokyo thì RPO = 0, nhưng commit chậm từ 5 ms lên {5 + E.rtt} ms. Đây là đánh đổi cốt lõi của cả bài.
          </p>
        </>
      ),
      log: log.warn(`số ghi có thể mất ≈ lag × ${fmt(E.writePeak)}/s ≈ ${fmt(E.lagN * E.writePeak)} ghi`),
    },
    () => {
      s.est = 6;
      s.tiles.lag = st(`${dec(E.lagN)} s`, 'kernel');
      s.tiles.rpo = st(`≈ ${fmt(E.lagN * E.writePeak)} ghi`, 'kernel');
    },
  );

  r.step(
    {
      title: `Máy: mỗi region ${E.apiPerRegion} API, vì region còn lại phải gánh 100%`,
      note: (
        <>
          <p>
            Một instance chịu ~{fmt(E.perApi)} req/s → {E.apiPerRegion} instance cho đỉnh. Lỗi hay gặp: chia đôi mỗi region 30 instance "vì có hai
            region". Khi một region chết, region còn lại phải nhận <b>100%</b> tải ngay, đúng lúc mọi khách hàng khác của cloud cũng đang xin máy
            ở đó.
          </p>
          <p>Nên để sẵn công suất (hoặc mua capacity reservation) chứ đừng trông vào autoscale lúc sự cố.</p>
        </>
      ),
      log: log.ok(`${E.apiPerRegion} API × 2 region · mỗi bên đủ 100%`),
    },
    () => {
      s.est = 7;
      say('Hai region không rẻ: gần gấp đôi hạ tầng để mua RTO và RPO', 'ok');
    },
  );

  /* ---------------- 3. Ngây thơ ---------------- */
  r.step(
    {
      title: 'Hiện tại: một region, ba AZ',
      note: (
        <>
          <p>
            Postgres primary ở AZ-a, standby đồng bộ ở AZ-b, API rải 3 AZ. Mất một AZ: tự failover trong ~30 s, không mất dữ liệu. Thiết kế này
            tốt và đủ cho phần lớn công ty.
          </p>
          <p>Nhưng cả 3 AZ dùng chung control plane, chung DNS nội bộ, chung một sai cấu hình. Mất cả region hiếm, nhưng có xảy ra.</p>
        </>
      ),
      log: log.app('1 region × 3 AZ: chịu được mất một AZ'),
    },
    () => {
      s.phase = 2;
      s.view = 'naive';
      s.naive = 1;
    },
  );

  r.step(
    {
      title: `Region chết ${E.outageHours} giờ: cả hệ thống đứng`,
      note: (
        <>
          <p>
            Không có gì ở nơi khác: chỉ ngồi chờ nhà cung cấp cloud. {E.outageHours} giờ × {E.orderAvg} đơn/s × ${E.orderUsd} ≈{' '}
            <b>${fmt(E.outageUsd / 1e6)} triệu</b> doanh thu, chưa kể khách bỏ đi. Dữ liệu không mất (đĩa còn), nhưng không dùng được.
          </p>
        </>
      ),
      log: log.warn(`region chết ${E.outageHours} h → ~$${fmt(E.outageUsd / 1e6)}M doanh thu`),
    },
    () => {
      s.naive = 2;
      s.tiles.rto = st(`${E.outageHours} giờ`, 'danger');
      s.tiles.err = st('100% user', 'danger');
      say('Một region = một điểm chết, dù có 3 AZ', 'danger');
    },
  );

  r.step(
    {
      title: `"DR" bằng backup mỗi đêm: RPO 24 h, RTO ~${dec(E.naiveRtoS / 3600)} h`,
      note: (
        <>
          <p>
            Cách ngây thơ đầu tiên: mỗi đêm snapshot DB copy sang Tokyo. Khi sập: dựng máy, khôi phục {E.dbTB} TB ở ~250 MB/s mất{' '}
            {dec(E.restoreS / 3600)} h, cộng dựng app, làm ấm cache: ~{dec(E.naiveRtoS / 3600)} h. Mất tới 24 giờ dữ liệu: tới{' '}
            {fmt(E.backupLossOrders)} đơn.
          </p>
          <p>
            Cách ngây thơ thứ hai là script "ping không được thì promote Tokyo". Script đó gây ra sự cố tệ hơn cả mất điện: xem phần sự cố.
          </p>
        </>
      ),
      code: 'ctl:@naive',
      log: log.warn(`backup đêm: RPO 24 h · RTO ~${dec(E.naiveRtoS / 3600)} h`),
    },
    () => {
      s.naive = 3;
      s.tiles.rpo = st('tới 24 h', 'danger');
      s.tiles.rto = st(`~${dec(E.naiveRtoS / 3600)} h`, 'danger');
    },
  );

  /* ---------------- 4. Kiến trúc ---------------- */
  r.step(
    {
      title: 'Hộp 1: region Tokyo + replication bất đồng bộ',
      note: (
        <>
          <p>
            Dựng region B ở Tokyo giống hệt A. Postgres: streaming replication async từ A. Kafka: MirrorMaker 2. S3: cross-region replication.
            Redis: không replicate, cache ở B được làm ấm bằng traffic đọc của khách Nhật.
          </p>
          <p>Hạ tầng dựng bằng Terraform từ cùng một mã, để B không "lệch" A theo thời gian.</p>
        </>
      ),
      code: at('failover.sql', '(1) Ở A..pg_reload_conf()'),
      log: log.app(`A → B: WAL async · lag ${dec(E.lagN)} s`),
    },
    () => {
      s.phase = 3;
      s.view = 'geo';
      s.shown = ['users', 'a', 'b', 'link'];
      s.a = regA('passive', false);
      s.b = regB('passive');
      s.link = { v: `WAL async · lag ${dec(E.lagN)} s`, tone: 'net', cut: false };
      s.tiles = { lag: st(`${dec(E.lagN)} s`, 'kernel'), rpo: st(`≈ ${fmt(E.lagN * E.writePeak)} ghi`, 'kernel'), rto: st('—'), err: st('0', 'ok'), prim: st('A · epoch 7', 'app') };
      say('Dữ liệu đã có ở nơi thứ hai, trễ chưa tới 1 giây', 'app');
    },
  );

  r.step(
    {
      title: 'Hộp 2: geo-DNS / global load balancer',
      note: (
        <>
          <p>
            <code>api.shop.vn</code> dùng DNS theo độ trễ (Route 53 latency routing) có health check: khách VN về A, khách Nhật về B. TTL {E.ttl}{' '}
            s: đổi bản ghi thì sau ~{E.ttl} s phần lớn client theo.
          </p>
          <p>
            Phương án nhanh hơn: anycast (AWS Global Accelerator, Cloudflare): một IP cho cả hai region, chuyển trong ~30 s, không phụ thuộc cache
            DNS của client.
          </p>
        </>
      ),
      log: log.app(`geo-DNS: VN → A, Nhật → B · TTL ${E.ttl} s`),
    },
    () => {
      s.shown.push('dns');
      s.dns = st('VN → A 60% · Nhật → B 40%', 'dns');
      s.routeA = 'dns';
      s.routeB = 'dns';
    },
  );

  r.step(
    {
      title: 'Hộp 3: region C làm trọng tài, lease + epoch',
      note: (
        <>
          <p>
            Hai region không thể tự phân xử: khi mạng giữa chúng đứt, mỗi bên đều thấy bên kia "chết". Cần bên thứ ba. etcd 3 member ở A, B và
            một region nhỏ C: đa số là 2/3.
          </p>
          <p>
            Primary giữ <b>lease</b> qua Patroni/DCS. Không gia hạn được phải ngừng Postgres; watchdog/STONITH bảo vệ cả trường hợp agent bị pause. Mỗi lần đổi primary,{' '}
            <b>epoch</b> tăng 1: mọi lần ghi và sự kiện mang epoch, nơi nhận từ chối epoch cũ.
          </p>
        </>
      ),
      code: 'ctl:@lease',
      log: log.app('etcd A + B + C · lease /db/leader TTL 10 s · epoch 7'),
    },
    () => {
      s.shown.push('wit');
      s.wit = st('etcd 3/3 · leader = A · epoch 7', 'dns');
    },
  );

  r.step(
    {
      title: `Hộp 4: chọn mô hình ghi: ${TOPO_NAME[topo]}`,
      note: (
        <>
          <p>
            {topo === 'passive'
              ? 'A nhận mọi lần ghi, B là bản sao nóng sẵn sàng thay. Đơn giản nhất, và là thứ phần lớn công ty nên làm trước.'
              : topo === 'home'
                ? 'Mỗi user có một home region; region nào cũng là primary cho nửa số user và replica cho nửa kia.'
                : 'Cả hai region nhận ghi cho mọi user và đồng bộ hai chiều; xung đột được giải bằng ' +
                  (topo === 'lww' ? 'timestamp (last-write-wins).' : 'kiểu dữ liệu tự gộp (CRDT).')}
          </p>
          <p>Phần tiếp theo đi sâu vào cách ghi của mô hình này, rồi mới tới sự cố.</p>
        </>
      ),
      code: topo === 'passive' ? at('failover.sql', '(2) Đo lag..FROM pg_stat_replication') : 'ctl:@home',
      log: log.app(`mô hình: ${TOPO_NAME[topo]}`),
    },
    () => {
      s.a = regA(topo, false);
      s.b = regB(topo);
      s.link = { v: aa ? 'đồng bộ hai chiều · 0,8 s' : topo === 'home' ? 'WAL async hai chiều · 0,8 s' : `WAL async · lag ${dec(E.lagN)} s`, tone: 'net', cut: false };
      s.tiles.prim = st(topo === 'passive' ? 'A · epoch 7' : topo === 'home' ? 'A + B theo user' : 'A + B (mọi user)', 'app');
      say(CONF[topo].verdict, 'app');
    },
  );

  /* ---------------- 5. Đi sâu: mô hình ghi ---------------- */
  CONF[topo].stages.forEach((cs, i) => {
    r.step(
      {
        title: cs.title,
        note: cs.note,
        code: cs.code,
        log: cs.tone === 'danger' ? log.warn(cs.log) : log.app(cs.log),
      },
      () => {
        if (i === 0) s.phase = 4;
        s.view = 'conf';
        s.conf = i + 1;
        say(i === 3 ? CONF[topo].verdict : cs.rows[cs.rows.length - 1][3], cs.tone);
      },
    );
  });

  /* ---------------- 6. Sự cố ---------------- */
  const errNow = part ? (aa ? 'A vẫn phục vụ' : 'khách vào A: OK') : O.usersHit;
  r.step(
    {
      title: part ? 'T+0: cáp biển chập, A và B không thấy nhau' : 'T+0: region A mất điện, cả 3 AZ',
      note: (
        <>
          {spike && (
            <p>
              Trước đó 1 phút, một job cập nhật giá 8 triệu sản phẩm chạy trên A: Tokyo replay không kịp, <b>lag vọt lên {E.lagSpike} s</b>.
            </p>
          )}
          {part ? (
            <p>
              Đường mạng giữa Singapore với Tokyo và C đứt. A <b>vẫn sống</b> và vẫn phục vụ khách VN: mọi thứ A commit từ giờ không sang được B.
              Từ phía B và C, A trông y như đã chết.
            </p>
          ) : (
            <p>
              Cả region A tắt. Các bản ghi WAL đang trên đường đi (0/9A3F, 0/9A40) không bao giờ tới B. Đĩa của A vẫn còn, nhưng không ai đọc
              được cho tới khi có điện lại.
            </p>
          )}
        </>
      ),
      log: part ? log.warn('T+0: đứt mạng SG ↔ Tokyo, SG ↔ C') : log.warn('T+0: region Singapore mất điện'),
    },
    () => {
      s.phase = 5;
      s.view = 'geo';
      s.shown = ['users', 'a', 'b', 'link', 'dns', 'wit'];
      s.a = regA(topo, spike);
      s.b = regB(topo);
      if (part) {
        s.a.wal = [...s.a.wal.slice(1).map((w) => [w[0], w[1], w[2] === 'fly' ? 'div' : w[2]] as [string, string, Ws]), ['9A41', 'đơn #882', 'div']];
        s.link = { v: '✂ đứt mạng A ↔ B', tone: 'danger', cut: true };
        s.wit = st('không thấy A · còn B + C = 2/3', 'kernel');
      } else {
        s.a = deadReg(s.a.wal);
        s.link = { v: '✂ A tắt: WAL dừng', tone: 'danger', cut: true };
        s.wit = st('mất member A · còn B + C = 2/3', 'kernel');
        s.routeA = 'danger';
      }
      s.panel = {
        title: 'Đồng hồ sự cố',
        rows: [
          ['T+0', part ? 'A còn sống, bị cô lập' : 'A tắt hẳn', 'danger'],
          ['Lag lúc đó', lagTxt, spike ? 'danger' : 'kernel'],
          ['B đã có tới', 'LSN 0/9A3E', 'net'],
        ],
        foot: spike ? 'job cập nhật giá đẩy lag lên 30 s' : 'WAL 0/9A3F trở đi chưa sang',
        tone: 'danger',
      };
      s.tiles.lag = st(lagTxt, spike ? 'danger' : 'kernel');
      s.tiles.rpo = st('đang tính…', 'kernel');
      s.tiles.rto = st('T+0', 'danger');
      s.tiles.err = st(errNow, part ? 'kernel' : 'danger');
      say(part ? 'Khó nhất: A không chết, chỉ bị cô lập' : 'A chết: cái gì chưa sang B thì giờ không với tới', 'danger');
    },
  );

  const rtoRows = (upto: number): [string, string, Tone][] =>
    O.parts.slice(0, upto).map((p) => [p[0], `${dur(p[1])} · ${p[2]}`, p[1] >= 600 ? 'danger' : 'dns'] as [string, string, Tone]);
  const nParts = O.parts.length;
  const sumTo = (upto: number) => O.parts.slice(0, upto).reduce((x, p) => x + p[1], 0);

  r.step(
    {
      title: 'Phát hiện: 30 s, cần đa số điểm đo đồng ý',
      note: (
        <>
          <p>
            Controller ở C chạy health check từ 3 nơi (B, C, và tỉ lệ lỗi của traffic thật vào A), mỗi 10 s. Cần 3 lần lỗi liên tiếp ở{' '}
            <b>ít nhất 2/3</b> điểm đo: một đường mạng chập không đủ để failover. Mất ~30 s.
          </p>
          {part ? (
            <p>
              Lưu ý: ở đây B và C đều không thấy A → 2/3 → điều kiện thoả, dù khách VN vẫn mua được hàng. Điểm đo từ chính traffic thật của A là
              tín hiệu duy nhất nói "A vẫn ổn", và nó thua phiếu.
            </p>
          ) : (
            <p>Cả 3 điểm đo đều lỗi: rõ ràng là A chết.</p>
          )}
        </>
      ),
      code: 'ctl:@health',
      log: log.warn(`T+30 s: ${part ? '2/3' : '3/3'} điểm đo báo A down`),
    },
    () => {
      s.panel = { title: 'RTO đang chạy', rows: rtoRows(1), foot: `đã trôi: ${dur(sumTo(1))}`, tone: 'dns' };
      s.tiles.rto = st(`T+${dur(sumTo(1))}`, 'kernel');
      s.wit = st(part ? 'A down? 2/3 điểm đo nói có' : 'A down: 3/3 điểm đo', 'kernel');
    },
  );

  // Bước rào / quyết định
  const decideTitle = aa
    ? 'Không cần promote: B vốn đã nhận ghi'
    : O.noFo
      ? 'Người trực quyết định: KHÔNG failover'
      : O.guard
        ? `Lag ${E.lagSpike} s > ngân sách ${E.rpoBudget} s: controller dừng lại, gọi người`
        : fo === 'auto'
          ? part
            ? 'Rào: xác nhận A ngừng ghi bằng watchdog/STONITH'
            : 'Rào: chờ lease của A hết hạn (12 s)'
          : fo === 'manual'
            ? 'Người quyết: 15 phút để page, họp và bấm nút'
            : 'Không fencing: controller promote ngay';
  r.step(
    {
      title: decideTitle,
      note: (
        <>
          {aa && (
            <p>
              Active-active không có "primary" để promote. Việc duy nhất: đưa khách đang vào A sang B. Phần đã ghi ở A mà chưa đồng bộ thì{' '}
              <b>kẹt</b> ở A cho tới khi A quay lại.
            </p>
          )}
          {!aa && O.noFo && (
            <p>
              On-call nhìn dashboard: traffic thật vào A vẫn 200 OK, chỉ đường liên region đứt. Failover lúc này = vứt mọi thứ A đang ghi. Quyết
              định: <b>không failover</b>, chờ mạng nối lại; B chỉ phục vụ đọc cũ. Con người chậm, nhưng đọc được tình huống mập mờ.
            </p>
          )}
          {!aa && !O.noFo && O.guard && (
            <p>
              Nếu tự promote B bây giờ là mất {E.lagSpike} s ghi (~{fmt(E.writePeak * O.share * E.lagSpike)} lần). Quy tắc: lag &gt; RPO thì
              không tự làm, page người. Đổi lại RTO dài thêm ~15 phút. Đây là lựa chọn có chủ đích giữa RPO và RTO.
            </p>
          )}
          {!aa && !O.noFo && !O.guard && fo === 'auto' && (
            <p>
              {part
                ? 'Patroni không gia hạn được leader key. Mô phỏng giả định watchdog/STONITH đã xác nhận A ngừng ghi trong 12 s; nếu không có xác nhận thì dừng tự động failover. Callback trong agent và default_transaction_read_only đều không đủ khi process bị pause.'
                : 'Controller phải xác minh A không thể ghi qua cơ chế fencing độc lập. Chỉ hết lease hoặc ping lỗi chưa chứng minh A đã chết; Patroni giữ leader key gắn lease trước khi B được promote.'}
            </p>
          )}
          {!aa && !O.noFo && !O.guard && fo === 'manual' && (
            <p>
              Pager kêu, on-call dậy, mở laptop, vào bridge, xác nhận cùng trưởng nhóm, chạy runbook: tắt hẳn A (chặn security group, dừng
              Postgres) rồi mới promote. Chắc chắn, nhưng ~15 phút.
            </p>
          )}
          {!aa && !O.noFo && !O.guard && fo === 'nofence' && (
            <p>
              Controller không chờ gì, không chắc A đã dừng ghi. {part ? 'Ở đây A vẫn sống và vẫn ghi: mầm của split-brain.' : 'Lần này A chết thật nên chưa thấy hậu quả.'}
            </p>
          )}
        </>
      ),
      code: aa ? 'ctl:@home' : O.guard ? 'ctl:@guard' : fo === 'auto' ? 'ctl:@lease' : 'ctl:@fence',
      log: O.noFo ? log.ok('quyết định: không failover') : O.guard ? log.warn('lag > RPO → page on-call') : log.app(decideTitle),
    },
    () => {
      const upto = aa ? 1 : O.noFo ? nParts : Math.min(nParts, fo === 'nofence' ? 2 : 3);
      s.panel = { title: 'RTO đang chạy', rows: rtoRows(upto), foot: O.noFo ? 'không failover: RTO = 0 cho khách vào A' : `đã trôi: ${dur(sumTo(upto))}`, tone: O.guard || (fo === 'manual' && !aa) ? 'kernel' : 'dns' };
      s.tiles.rto = st(O.noFo ? 'không failover' : `T+${dur(sumTo(upto))}`, O.noFo ? 'ok' : sumTo(upto) >= 600 ? 'danger' : 'kernel');
      if (!aa && part && fo === 'auto' && !O.noFo) {
        s.a.role = 'ĐÃ RÀO · ngừng ghi';
        s.a.tone = 'kernel';
        s.a.lines[1] = ['Postgres', 'watchdog/STONITH đã xác minh', 'kernel'];
        s.tiles.err = st('khách vào A: 503 ghi', 'danger');
      }
      if (O.noFo) s.tiles.err = st('khách VN: OK', 'ok');
      s.wit = st(O.noFo ? 'chờ người: giữ nguyên epoch 7' : aa ? 'không có leader để đổi' : fo === 'nofence' ? 'bỏ qua lease' : 'lease A hết hạn', O.noFo ? 'ok' : 'kernel');
    },
  );

  r.step(
    {
      title: aa ? 'Không có bước promote' : O.noFo ? 'B giữ nguyên replica, chờ mạng' : 'Promote B: epoch 7 → 8, timeline mới',
      note: (
        <>
          {aa ? (
            <p>B tiếp tục nhận ghi như mọi khi. Riêng mô hình này, RTO chỉ là phát hiện + chuyển DNS.</p>
          ) : O.noFo ? (
            <p>Không promote. Khách Nhật vẫn ghi qua A? Không: đường tới A đứt. Họ chỉ đọc được, ghi nhận lỗi rõ ràng "thử lại sau".</p>
          ) : (
            <>
              <p>
                Controller dùng transaction etcd: chỉ tăng epoch nếu epoch vẫn là 7 (hai controller chạy cùng lúc thì chỉ một thắng). Rồi{' '}
                <code>pg_promote()</code> trên B: B sang timeline mới, nhận ghi. Pool kết nối của API ở B kết nối lại: ~20 s.
              </p>
              <p>Từ giờ mọi lần ghi và sự kiện Kafka mang epoch 8. Consumer gặp epoch 7 thì từ chối.</p>
            </>
          )}
        </>
      ),
      code: aa ? 'ctl:@home' : O.noFo ? at('failover.sql', '(3) Đo tại B..pg_last_wal_replay_lsn() AS replayed') : 'ctl:@fence',
      log: aa ? log.app('active-active: bỏ qua promote') : O.noFo ? log.app('không promote') : log.ok('B = primary · epoch 8 · timeline 8'),
    },
    () => {
      if (!aa && !O.noFo) {
        s.b.role = topo === 'home' ? 'PRIMARY cho cả hai nhóm · epoch 8' : 'PRIMARY · epoch 8';
        s.b.tone = 'ok';
        s.b.lines[1] = ['Postgres', 'primary · timeline 8', 'ok'];
        s.b.lines[2] = ['Nguồn', 'tự ghi', 'ok'];
        s.b.wal = [...s.b.wal, ['9A3F′', 'đơn #882 (t8)', 'new']];
        s.wit = st('leader = B · epoch 8', 'ok');
        s.tiles.prim = st(fo === 'nofence' && part ? 'A (7) + B (8)!' : 'B · epoch 8', fo === 'nofence' && part ? 'danger' : 'ok');
      }
      const upto = aa ? 1 : O.noFo ? nParts : nParts - 1;
      s.panel = { title: 'RTO đang chạy', rows: rtoRows(upto), foot: O.noFo ? 'không failover: RTO = 0 cho khách vào A' : `đã trôi: ${dur(sumTo(upto))}`, tone: 'dns' };
      if (!O.noFo) s.tiles.rto = st(`T+${dur(sumTo(upto))}`, sumTo(upto) >= 600 ? 'danger' : 'kernel');
    },
  );

  r.step(
    {
      title: O.noFo ? 'DNS giữ nguyên: khách VN vẫn vào A' : `Đổi DNS: TTL ${E.ttl} s, và những client không chịu nghe`,
      note: O.noFo ? (
        <p>A vẫn phục vụ khách VN bình thường. Khi mạng nối lại, B replay phần WAL bị dồn và bắt kịp: không mất gì, không ai phải đối soát.</p>
      ) : (
        <>
          <p>
            Controller đổi bản ghi <code>api.shop.vn</code> sang Tokyo, TTL {E.ttl} s. Sau ~{E.ttl} s phần lớn client theo. Còn ~5–10% bám IP cũ
            hàng phút: resolver của ISP giữ lâu hơn TTL, JVM cache DNS, app di động giữ kết nối keep-alive.
          </p>
          <p>Anycast (Global Accelerator) bỏ được phần này: IP không đổi, chỉ đường đi đổi, ~30 s.</p>
        </>
      ),
      code: O.noFo ? undefined : 'ctl:@promote',
      log: O.noFo ? log.ok('DNS giữ nguyên') : log.ok(`DNS → Tokyo · RTO tổng ${dur(O.rto)}`),
    },
    () => {
      if (!O.noFo) {
        s.dns = st('mọi khách → B · TTL 60 s', 'ok');
        s.routeA = part ? 'kernel' : null;
        s.routeB = 'ok';
        s.tiles.err = st(part && fo === 'nofence' && !aa ? '~10% vẫn vào A' : 'về 0 sau TTL', part && fo === 'nofence' && !aa ? 'danger' : 'ok');
        s.tiles.rto = st(dur(O.rto), O.rto > 300 ? 'danger' : 'ok');
      }
      s.panel = {
        title: O.noFo ? 'Không failover' : `RTO = ${dur(O.rto)}`,
        rows: rtoRows(nParts),
        foot: O.noFo ? 'khách VN không bị gián đoạn' : O.rto > 300 ? 'vượt SLO 5 phút' : 'trong SLO 5 phút',
        tone: O.noFo ? 'ok' : O.rto > 300 ? 'danger' : 'ok',
      };
      say(O.noFo ? 'Lần này "không làm gì" là quyết định đúng' : `RTO ${dur(O.rto)}: ${O.rto > 300 ? 'vượt' : 'trong'} SLO 5 phút`, O.noFo || O.rto <= 300 ? 'ok' : 'danger');
    },
  );

  r.step(
    {
      title: aa
        ? `RPO: ${fmt(O.stuck)} lần ghi kẹt ở A, chưa mất`
        : O.noFo
          ? 'RPO: 0, vì không failover'
          : `RPO: mất ${fmt(O.lost)} lần ghi (~${fmt(O.lostOrders)} đơn)`,
      note: (
        <>
          {aa ? (
            <p>
              Các lần ghi ở A chưa kịp đồng bộ không mất: chúng nằm trên A và sẽ được đồng bộ khi A quay lại. Lúc đó{' '}
              {topo === 'lww' ? 'LWW sẽ âm thầm bỏ bản nào có ts nhỏ hơn: có thể là bản khách nghĩ đã lưu.' : 'CRDT gộp chúng vào, không mất gì; nhưng bất biến như tồn kho có thể đã bị vượt.'}
            </p>
          ) : O.noFo ? (
            <p>Không promote nên không có hai lịch sử. Toàn bộ WAL của A sẽ sang B khi mạng nối lại.</p>
          ) : (
            <>
              <p>
                Mất = mọi thứ A đã commit mà B chưa có: lag {lagTxt}
                {O.demoteS ? ` + ${O.demoteS} s A còn ghi trước khi tự rào` : ''} × {fmt(E.writePeak * O.share)} ghi/s
                {topo === 'home' ? ' (chỉ nửa user có home ở A)' : ''} = <b>{fmt(O.lost)}</b> lần ghi, khoảng {fmt(O.lostOrders)} đơn.{' '}
                {O.lost / (E.writePeak * O.share) > E.rpoBudget ? `Vượt RPO ${E.rpoBudget} s.` : `Trong RPO ${E.rpoBudget} s.`}
              </p>
              <p>
                "Mất" nghĩa là mất khỏi hệ thống đang chạy. Chúng vẫn nằm trên đĩa A; khi A có điện lại phải trích ra và đối soát tay (đơn đã trả
                tiền thì tạo lại từ dữ liệu cổng thanh toán).
              </p>
            </>
          )}
        </>
      ),
      code: at('failover.sql', '(3) Đo tại B..pg_last_wal_replay_lsn() AS replayed'),
      log: aa ? log.warn(`${fmt(O.stuck)} ghi kẹt ở A`) : O.noFo ? log.ok('RPO = 0') : log.warn(`mất ${fmt(O.lost)} ghi · ${fmt(O.lostOrders)} đơn`),
    },
    () => {
      s.a.wal = s.a.wal.map((w) => [w[0], w[1], w[2] === 'fly' || w[2] === 'div' ? (aa ? 'stuck' : O.noFo ? 'fly' : 'lost') : w[2]] as [string, string, Ws]);
      s.tiles.rpo = aa ? st(`${fmt(O.stuck)} kẹt`, 'kernel') : O.noFo ? st('0', 'ok') : st(`${fmt(O.lost)} ghi`, O.lost / (E.writePeak * O.share) > E.rpoBudget ? 'danger' : 'kernel');
      s.panel = {
        title: aa ? 'Ghi kẹt ở A' : O.noFo ? 'Không mất gì' : 'Thiệt hại RPO',
        rows: aa
          ? [
              ['Ghi kẹt', `${fmt(O.stuck)} lần`, 'kernel'],
              ['Khi A về', topo === 'lww' ? 'LWW bỏ bản ts nhỏ' : 'CRDT gộp hết', topo === 'lww' ? 'danger' : 'ok'],
            ]
          : O.noFo
            ? [['Ghi mất', '0', 'ok']]
            : [
                ['Cửa sổ', `${lagTxt}${O.demoteS ? ` + ${O.demoteS} s` : ''}`, 'kernel'],
                ['Ghi mất', fmt(O.lost), 'danger'],
                ['Đơn mất', `~${fmt(O.lostOrders)}`, 'danger'],
              ],
        foot: aa ? 'nằm trên đĩa A, chờ A sống lại' : O.noFo ? 'B bắt kịp khi mạng nối lại' : 'còn trên đĩa A: đối soát sau',
        tone: aa || O.noFo ? 'kernel' : 'danger',
      };
    },
  );

  const splitTitle = aa
    ? part
      ? topo === 'lww'
        ? 'Hai bên cùng ghi suốt lúc đứt mạng: nối lại thì LWW chọn bừa'
        : 'Hai bên cùng ghi suốt lúc đứt mạng: nối lại thì CRDT gộp'
      : 'Split-brain? Active-active vốn là "hai não" có chủ đích'
    : !part
      ? 'Split-brain? Chưa, vì A đã chết thật'
      : fo === 'nofence'
        ? `SPLIT-BRAIN: hai primary cùng nhận ghi, ${fmt(O.split)} lần ghi phân nhánh`
        : O.noFo
          ? 'Split-brain? Không: chỉ có một primary'
          : 'Split-brain? Không: A đã được xác minh ngừng ghi trước khi B lên';
  r.step(
    {
      title: splitTitle,
      note: (
        <>
          {!aa && part && fo === 'nofence' && (
            <>
              <p>
                A vẫn tin mình là primary (epoch 7) và vẫn nhận ghi từ ~40% khách còn cache DNS cũ trong phút đầu, ~10% trong 4 phút sau. B cũng là
                primary (epoch 8). Hai lịch sử tách nhau: <b>{fmt(O.split)}</b> lần ghi.
              </p>
              <p>
                Hậu quả thật: hai đơn cùng id do sequence của mỗi bên chạy độc lập, một món hàng cuối bán hai lần, một ví bị trừ ở bên này nhưng
                số dư cũ ở bên kia. Gộp lại không có công thức: phải đối soát tay từng bản ghi. Đây là lý do script "ping lỗi thì promote" nguy hiểm.
              </p>
            </>
          )}
          {!aa && part && fo === 'auto' && !O.noFo && (
            <p>
              Fencing bằng lease đã chặn A từ T+10 s, trước khi B được promote ở T+{dur(30 + 12)}. Không lúc nào có hai bên cùng ghi. Cái giá: một
              failover không cần thiết (A vẫn khoẻ) và {O.demoteS} s ghi cuối của A bị bỏ.
            </p>
          )}
          {!aa && O.noFo && <p>Một primary duy nhất suốt sự cố. Khi mạng nối lại, B bắt kịp WAL, không cần đối soát.</p>}
          {!aa && !part && (
            <p>
              A tắt nên không có ai ghi song song. Rủi ro split-brain thật sự đến lúc A <b>có điện lại</b>: Postgres A khởi động và vẫn nghĩ nó là
              primary. Xem bước failback.
            </p>
          )}
          {aa && (
            <p>
              {topo === 'lww'
                ? 'Mỗi khoá bị sửa ở cả hai nơi trong lúc đứt mạng sẽ mất một bản khi nối lại. Ở 12k ghi/s, chỉ cần 0,1% chạm cùng khoá là hàng nghìn cập nhật biến mất mà không có lỗi nào.'
                : 'CRDT gộp các thao tác của hai bên, không mất cập nhật. Nhưng các bất biến toàn cục (tồn kho ≥ 0) có thể đã bị vượt trong lúc hai bên không thấy nhau: cần bù bằng nghiệp vụ (huỷ đơn, xin lỗi, voucher).'}{' '}
              Fencing không áp dụng ở đây: không có leader để rào.
            </p>
          )}
        </>
      ),
      code: !aa && part && fo === 'nofence' ? 'ctl:@naive' : aa ? 'ctl:@home' : 'ctl:@lease',
      log: !aa && part && fo === 'nofence' ? log.warn(`split-brain: ${fmt(O.split)} ghi phân nhánh`) : log.ok('không có hai primary'),
    },
    () => {
      if (!aa && part && fo === 'nofence') {
        s.a.role = 'PRIMARY · epoch 7 (vẫn ghi!)';
        s.a.tone = 'danger';
        s.a.wal = [...s.a.wal.slice(-3), ['9A42', 'đơn #882 (t7)', 'div']];
        s.b.wal = [...s.b.wal.slice(-2), ['9A40′', 'đơn #882 (t8)', 'div']];
        s.tiles.prim = st('A (7) + B (8)!', 'danger');
        s.tiles.rpo = st(`${fmt(O.lost + O.split)} cần đối soát`, 'danger');
        s.panel = {
          title: 'Split-brain',
          rows: [
            ['Ghi phân nhánh', fmt(O.split), 'danger'],
            ['Đơn trùng id', 'có', 'danger'],
            ['Gộp tự động', 'không thể', 'danger'],
          ],
          foot: 'đối soát tay từng bản ghi',
          tone: 'danger',
        };
        say('Hai primary: tệ hơn cả đứng 15 phút', 'danger');
      } else if (aa && part) {
        s.a.wal = [...s.a.wal.slice(-3), ['T-12', 'giỏ u42 (A)', 'div']];
        s.b.wal = [...s.b.wal.slice(-2), ['T-12′', 'giỏ u42 (B)', 'div']];
        say(topo === 'lww' ? 'LWW: hội tụ, nhưng mất cập nhật lặng lẽ' : 'CRDT: hội tụ không mất, bất biến thì không giữ được', topo === 'lww' ? 'danger' : 'kernel');
      } else {
        say(!part ? 'Chưa có split-brain, nhưng hãy nhớ A rồi sẽ sống lại' : 'Một primary duy nhất tại mọi thời điểm', 'ok');
      }
    },
  );

  /* ---------------- 7. Sau failover ---------------- */
  r.step(
    {
      title: 'Read-your-writes sau failover: "đơn #881 của tôi đâu?"',
      note: (
        <>
          <p>
            u42 đặt đơn #881 lúc T−0,5 s, nhận email xác nhận. {aa || O.noFo ? 'Ở mô hình này đơn không mất, nhưng có thể tạm vắng ở B.' : 'Đơn nằm trong phần đuôi chưa sang B.'}{' '}
            Mở app sau failover: danh sách trống. Khách hoảng, đặt lại, gọi tổng đài.
          </p>
          <p>
            Cookie của u42 có LSN 0/9A3F; B mới tới 0/9A3E. API biết B <b>thiếu</b> lần ghi của khách này, nên hiện "đơn đang được xác nhận" thay
            vì "không có đơn", và tra cổng thanh toán theo idempotency key để tạo lại đơn đã trả tiền.
          </p>
        </>
      ),
      code: 'ctl:@ryw',
      log: log.app('cookie LSN 0/9A3F > B 0/9A3E → "đang xác nhận" + đối soát thanh toán'),
    },
    () => {
      s.phase = 6;
      s.panel = {
        title: 'u42 sau failover',
        rows: [
          ['Cookie LSN', '0/9A3F', 'app'],
          ['B đã replay', '0/9A3E', 'kernel'],
          ['Hiển thị', '"đơn đang xác nhận"', 'ok'],
          ['Đối soát', 'theo idempotency key', 'ok'],
        ],
        foot: 'không nói "không có đơn" khi chưa chắc',
        tone: 'ok',
      };
      say('Biết mình thiếu gì quan trọng ngang việc không thiếu', 'ok');
    },
  );

  const zombie = fo === 'nofence' && !aa && !O.noFo;
  r.step(
    {
      title: O.noFo
        ? 'Mạng nối lại: B bắt kịp, không có gì để failback'
        : aa
          ? 'A sống lại: đồng bộ phần kẹt, trả traffic về dần'
          : zombie
            ? 'Failback: A có điện lại và tự nhận là primary'
            : 'Failback: A về làm replica, rồi chuyển lại có kế hoạch',
      note: (
        <>
          {O.noFo ? (
            <p>
              Đường mạng nối lại sau 40 phút. B nhận phần WAL bị dồn (~{fmt((E.writeAvg * E.walKB * 2400) / 1000)} MB), replay trong vài phút và bắt
              kịp. Không có timeline thứ hai, không pg_rewind, không đối soát. Postmortem: vì sao health check lại bỏ phiếu "A chết" khi khách
              vẫn mua được hàng.
            </p>
          ) : aa ? (
            <p>
              A lên lại nhưng chưa nhận traffic. Phần ghi kẹt ở A được đồng bộ sang B và ngược lại;{' '}
              {topo === 'lww' ? 'LWW chọn bản ts lớn hơn cho từng khoá, nên vài cập nhật của khách sẽ biến mất.' : 'CRDT gộp hết, không mất gì.'}{' '}
              Khi lag về gần 0 mới trả 60% khách VN về A, tăng dần theo trọng số DNS để cache A kịp ấm.
            </p>
          ) : zombie ? (
            <p>
              Không có lease nên khi A khởi động, Postgres A vẫn là primary epoch 7. Client còn cache IP cũ lại ghi vào A: split-brain lần hai,
              ngay sau sự cố. Luật: <b>một node từng là primary không bao giờ tự nhận lại vai trò</b>; phải hỏi trọng tài trước.
            </p>
          ) : (
            <p>
              A khởi động, agent hỏi etcd: leader = B, epoch 8 → A ở chỉ đọc. Lưu bản sao đuôi WAL của A (để đối soát), chạy{' '}
              <code>pg_rewind</code> để A theo timeline của B, rồi A thành replica của B.
            </p>
          )}
          {!O.noFo && !aa && (
            <p>
              Không failback tự động. Chọn giờ thấp điểm (03:00), tạm cho A đồng bộ (RPO = 0), dừng ghi ~5 s, promote A, đổi DNS. Đây là một{' '}
              <b>switchover</b> có kế hoạch: ~30 s, không mất gì. Hoặc ở lại Tokyo: không có luật nào bắt phải quay về.
            </p>
          )}
        </>
      ),
      code: O.noFo ? at('failover.sql', '(2) Đo lag..FROM pg_stat_replication') : aa ? 'ctl:@home' : at('failover.sql', '(8) Failback..pg_rewind'),
      log: zombie
        ? log.warn('A khởi động là primary epoch 7: zombie')
        : O.noFo
          ? log.ok('B bắt kịp WAL, không cần failback')
          : aa
            ? log.app('A: đồng bộ phần kẹt, trả traffic dần')
            : log.ok('A: pg_rewind → replica của B → switchover 03:00'),
    },
    () => {
      s.a = regA(topo, false);
      s.link = { v: aa ? 'đồng bộ lại hai chiều' : O.noFo ? `A → B: bắt kịp WAL` : 'B → A: WAL async', tone: 'net', cut: false };
      if (O.noFo) {
        s.b = regB(topo);
        s.a.wal = [
          ['9A3F', 'đơn #881', 'ok'],
          ['9A40', 'tồn kho −1', 'ok'],
          ['9A41', 'đơn #882', 'ok'],
        ];
        s.wit = st('leader = A · epoch 7', 'ok');
        s.tiles.rpo = st('0', 'ok');
        s.tiles.err = st('0', 'ok');
        s.panel = {
          title: 'Sau khi mạng nối lại',
          rows: [
            ['Primary', 'vẫn A · epoch 7', 'ok'],
            ['B', 'replay WAL dồn', 'net'],
            ['Đối soát', 'không cần', 'ok'],
          ],
          foot: 'postmortem: health check bỏ phiếu sai',
          tone: 'ok',
        };
        say('Không failover = không có gì để dọn', 'ok');
        return;
      }
      if (aa) {
        s.wit = st('không có leader để đổi', 'dns');
        s.panel = {
          title: 'A quay lại',
          rows: [
            ['1', 'A lên, chưa nhận traffic', 'kernel'],
            ['2', 'đồng bộ phần kẹt', 'net'],
            ['3', topo === 'lww' ? 'LWW: bỏ bản ts nhỏ' : 'CRDT: gộp hết', topo === 'lww' ? 'danger' : 'ok'],
            ['4', 'trả traffic về A dần', 'ok'],
          ],
          foot: 'trọng số DNS 10% → 60%',
          tone: 'ok',
        };
        say('Active-active: quay về là chuyện đồng bộ và trọng số, không phải promote', 'ok');
        return;
      }
      if (zombie) {
        s.a.role = 'PRIMARY · epoch 7 (zombie)';
        s.a.tone = 'danger';
        s.a.wal = [...s.a.wal.slice(-3), ['9A41', 'đơn #990 (t7)', 'div']];
        s.link = { v: '✗ A không nhận WAL từ B', tone: 'danger', cut: true };
        s.tiles.prim = st('A (7) + B (8)!', 'danger');
        s.wit = st('không ai hỏi trọng tài', 'danger');
        s.panel = {
          title: 'Zombie primary',
          rows: [
            ['A', 'primary · epoch 7', 'danger'],
            ['B', 'primary · epoch 8', 'ok'],
            ['Client cache cũ', 'ghi vào A', 'danger'],
          ],
          foot: 'cần: hỏi trọng tài trước khi nhận ghi',
          tone: 'danger',
        };
        say('Không fencing: sự cố thứ hai đến ngay khi sự cố thứ nhất kết thúc', 'danger');
        return;
      }
      s.a.role = 'REPLICA của B · chỉ đọc';
      s.a.tone = 'net';
      s.a.lines[0] = ['API', `×${E.apiPerRegion} · chờ switchover`, 'net'];
      s.a.lines[1] = ['Postgres', 'pg_rewind → replica', 'net'];
      s.a.wal = [
        ['9A3D', 'đơn #880', 'ok'],
        ['9A3E', 'giỏ u42', 'ok'],
        ['9A3F′', 'đơn #882 (t8)', 'new'],
      ];
      s.wit = st('leader = B · epoch 8', 'ok');
      s.panel = {
        title: 'Failback có kế hoạch',
        rows: [
          ['1', 'lưu đuôi WAL của A', 'kernel'],
          ['2', 'pg_rewind → replica', 'net'],
          ['3', '03:00: sync, dừng ghi 5 s', 'dns'],
          ['4', 'promote A, đổi DNS', 'ok'],
        ],
        foot: 'switchover: RPO 0, ~30 s',
        tone: 'ok',
      };
      say('Failback là một switchover có kế hoạch, không phải phản xạ', 'ok');
    },
  );

  r.step(
    {
      title: 'Game day: diễn tập failover mỗi quý',
      note: (
        <>
          <p>
            Failover chưa từng chạy thì không chạy được. Mỗi quý: chặn traffic tới A ở staging, rồi ở production giờ thấp điểm, đo RTO/RPO thật
            và so với mục tiêu. Lần đầu luôn tìm ra thứ không ai ngờ.
          </p>
          <p>Bảng bên là những gì một lần diễn tập đầu tiên điển hình tìm thấy, và cách sửa.</p>
        </>
      ),
      log: log.app('game day: đo RTO thật, sửa runbook'),
    },
    () => {
      s.view = 'drill';
      s.drill = 1;
      say('Diễn tập lần 1: RTO thật 41 phút so với mục tiêu 5', 'kernel');
    },
  );

  /* ---------------- 8. Chi phí ---------------- */
  r.step(
    {
      title: `Chi phí: ~$${fmt(COST_SUM / 1000)}k/tháng, gần gấp đôi một region`,
      note: (
        <>
          <p>
            Region B có cùng số máy với A (để gánh 100%). Phí truyền dữ liệu liên region ~${fmt(E.crossUsd)}/tháng. Region C chỉ chạy etcd và
            controller. So với ~${fmt(E.outageUsd / 1e6)} triệu cho một lần sập 4 giờ, đây là phí bảo hiểm.
          </p>
        </>
      ),
      log: log.app(`≈ $${fmt(COST_SUM)}/tháng`),
    },
    () => {
      s.phase = 7;
      s.view = 'cost';
      s.cost = 1;
    },
  );

  r.step(
    {
      title: 'Bảng đánh đổi: chọn gì, khi nào',
      note: (
        <>
          <p>
            Mặc định nên chọn: active-passive, async giữa region, failover tự động có lease + epoch, chặn tự động khi lag vượt RPO. Lên active-active
            theo home region khi ghi từ xa quá chậm hoặc cần giảm phạm vi ảnh hưởng. LWW/CRDT chỉ cho dữ liệu hợp với nó.
          </p>
        </>
      ),
      log: log.ok('active-passive + fencing trước; home region khi cần'),
    },
    () => {
      s.cost = 2;
      say('Không có mô hình "tốt nhất": có mô hình hợp với từng loại dữ liệu', 'ok');
    },
  );

  r.step(
    {
      title: 'Nếu phỏng vấn: những ý cần nói',
      note: (
        <p>
          Nói RPO/RTO trước, ước lượng số ghi mất ≈ lag × tốc độ ghi, tách RTO thành phát hiện + rào + quyết định + promote + DNS, rồi nói về split-brain và
          fencing. Người phỏng vấn muốn nghe bạn hỏi "nếu chỉ đứt mạng thì sao?".
        </p>
      ),
      log: log.ok('tóm tắt'),
    },
    () => {
      s.view = 'pv';
      say('RPO, RTO, fencing, mô hình ghi, diễn tập', 'dns');
    },
  );

  return r.frames;
}

/* ================================================================
   View
   ================================================================ */

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 12 };
const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };

function PhaseBar({ phase }: { phase: number }) {
  return (
    <Html x={10} y={6} w={940} h={36}>
      <div style={{ display: 'flex', gap: 4, alignItems: 'center', whiteSpace: 'nowrap' }}>
        {PHASES.map((ph, i) => {
          const done = i < phase;
          const now = i === phase;
          return (
            <span
              key={ph}
              style={{
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: 13.5,
                border: `1.5px solid ${now ? 'var(--c-dns)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                background: now ? 'var(--c-dns)' : 'transparent',
                color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
              }}
            >
              {done ? '✓ ' : ''}
              {i + 1}. {ph}
            </span>
          );
        })}
      </div>
    </Html>
  );
}

function Tile({ label, s }: { label: string; s: Stat }) {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        border: `1.5px solid var(--c-${s.tone})`,
        background: `color-mix(in srgb, var(--c-${s.tone}) 10%, transparent)`,
        borderRadius: 10,
        padding: '2px 8px',
      }}
    >
      <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
      <div style={{ fontSize: 15.5, fontWeight: 700, color: `var(--c-${s.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {s.v}
      </div>
    </div>
  );
}

function ReqView({ req }: { req: number }) {
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Sàn của bạn chạy ở một region. Thiết kế để khi cả region đó mất, hệ thống vẫn bán hàng được trong vài phút và mất ít dữ
          liệu nhất. Nói rõ mất bao nhiêu, đứng bao lâu."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Duyệt, tìm kiếm, giỏ, đặt đơn, thanh toán</li>
              <li>Khách VN và Nhật/Hàn đều được phục vụ gần</li>
              <li>Chuyển sang region khác khi region chính chết</li>
              <li>Quay về (failback) mà không mất dữ liệu</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng (SLO)</b>
            <ul style={ul}>
              <li>Sẵn sàng 99,95% (~22 phút/tháng)</li>
              <li>RTO ≤ 5 phút khi mất cả region</li>
              <li>RPO ≤ {E.rpoBudget} s cho đơn hàng</li>
              <li>Tiền: nguồn bền vững + đối soát</li>
              <li>Đọc p99 ≤ 200 ms ở cả VN và Nhật</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Mất một AZ (đã có multi-AZ)</li>
              <li>Hơn 2 region phục vụ</li>
              <li>Thảm hoạ do xoá nhầm dữ liệu (cần backup, không phải replica)</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> dữ liệu nào được phép mất vài giây, dữ liệu nào không · ai được quyền bấm failover · khách ở đâu · ngân sách
          có cho gấp đôi hạ tầng không · bao lâu diễn tập một lần?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> {fmt(E.dau / 1e6)} triệu DAU · đỉnh 20:00 · ~{E.walKB} KB WAL mỗi lần ghi · Singapore ↔ Tokyo RTT {E.rtt} ms
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 150 }}>Đại lượng</th>
              <th style={{ ...th, width: 260 }}>Phép tính</th>
              <th style={{ ...th, width: 160 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: i >= n - 2 && i < n ? 'color-mix(in srgb, var(--c-dns) 12%, transparent)' : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 11.5 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700 }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function Bar({ label, value, max, cap, tone, note }: { label: string; value: number; max: number; cap?: number; tone: Tone; note: string }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5 }}>
        <span>{label}</span>
        <b style={{ color: `var(--c-${tone})` }}>{note}</b>
      </div>
      <div style={{ position: 'relative', height: 14, borderRadius: 7, background: 'var(--panel-2)', border: '1px solid var(--line-2)' }}>
        <div style={{ width: `${Math.min(100, (value / max) * 100)}%`, height: '100%', borderRadius: 7, background: `var(--c-${tone})`, opacity: 0.75 }} />
        {cap != null && <div style={{ position: 'absolute', left: `${(cap / max) * 100}%`, top: -3, bottom: -3, borderLeft: '2px dashed var(--text)' }} />}
      </div>
    </div>
  );
}

function NaiveView({ n }: { n: number }) {
  const az = (name: string, on: boolean, sub: string) => (
    <div style={{ ...card(on ? 'app' : 'danger'), padding: '4px 8px', fontSize: 13.5, textAlign: 'center' }}>
      <b>{name}</b>
      <div style={{ color: on ? 'var(--muted)' : 'var(--c-danger)', fontSize: 12.5 }}>{sub}</div>
    </div>
  );
  const dead = n >= 2;
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div style={card(dead ? 'danger' : 'app')}>
          <b>Region Singapore</b> <span style={{ color: 'var(--muted)' }}>· 3 AZ · mọi thứ ở đây</span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginTop: 8 }}>
            {az('AZ-a', !dead, dead ? 'mất điện' : 'PG primary · 20 API')}
            {az('AZ-b', !dead, dead ? 'mất điện' : 'PG sync · 20 API')}
            {az('AZ-c', !dead, dead ? 'mất điện' : 'PG async · 20 API')}
          </div>
          <div style={{ marginTop: 10, fontSize: 14 }}>
            Mất một AZ: failover trong region ~30 s, RPO 0.
            {dead && (
              <div style={{ color: 'var(--c-danger)', marginTop: 4 }}>
                Mất cả region: control plane, DNS nội bộ, cả 3 AZ cùng lúc. Không còn gì để chuyển sang.
              </div>
            )}
          </div>
        </div>
        <div style={card(n >= 3 ? 'danger' : 'muted', n >= 2)}>
          <b>{n >= 3 ? 'DR bằng backup mỗi đêm sang Tokyo' : 'Khi region chết'}</b>
          <Bar label="Thời gian đứng / SLO 5 phút" value={n >= 3 ? E.naiveRtoS / 60 : E.outageHours * 60} max={280} cap={5} tone="danger" note={n >= 3 ? `~${dec(E.naiveRtoS / 3600)} giờ` : `${E.outageHours} giờ (chờ cloud)`} />
          <Bar label="Dữ liệu mất / SLO 5 s" value={n >= 3 ? 24 : 0} max={26} cap={0.1} tone="danger" note={n >= 3 ? 'tới 24 giờ' : '0, nhưng không dùng được'} />
          {n >= 3 && (
            <div style={{ marginTop: 10, fontSize: 14 }}>
              Khôi phục {E.dbTB} TB ở 250 MB/s: {dec(E.restoreS / 3600)} h · mất tới {fmt(E.backupLossOrders)} đơn · backup vẫn cần (chống xoá nhầm),
              nhưng không phải là DR.
            </div>
          )}
        </div>
      </div>
    </Html>
  );
}

/* --- Sơ đồ hai region --- */
const RA: [number, number, number, number] = [15, 118, 290, 322];
const RB: [number, number, number, number] = [655, 118, 290, 322];
const WS_TXT: Record<Ws, [string, Tone]> = {
  ok: ['✓ ở cả hai', 'ok'],
  fly: ['⏳ đang gửi', 'kernel'],
  lost: ['✗ mất khỏi B', 'danger'],
  stuck: ['kẹt ở A', 'kernel'],
  div: ['⑂ phân nhánh', 'danger'],
  new: ['✓ ghi mới', 'ok'],
  local: ['ghi tại đây', 'app'],
};

function RegionBox({ name, sub, at, reg, on }: { name: string; sub: string; at: [number, number, number, number]; reg: Reg; on: boolean }) {
  if (!on) return null;
  const [x, y, w, h] = at;
  return (
    <Box x={x} y={y} w={w} h={h} title={name} sub={sub} tone={reg.tone} active={reg.tone === 'danger' || reg.tone === 'ok'} dashed={reg.dead}>
      <Html x={8} y={46} w={w - 16} h={h - 54}>
        <div style={{ fontSize: 12.5, opacity: reg.dead ? 0.85 : 1 }}>
          <div
            style={{
              display: 'inline-block',
              padding: '1px 8px',
              borderRadius: 999,
              fontWeight: 700,
              fontSize: 12.5,
              color: 'var(--bg)',
              background: `var(--c-${reg.tone})`,
              marginBottom: 4,
              whiteSpace: 'nowrap',
              maxWidth: '100%',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {reg.role}
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <tbody>
              {reg.lines.map((l) => (
                <tr key={l[0]} style={{ borderTop: '1px solid var(--line-2)' }}>
                  <td style={{ padding: '2px 2px', width: 78, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{l[0]}</td>
                  <td style={{ padding: '2px 2px', color: l[2] === 'muted' ? undefined : `var(--c-${l[2]})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {l[1]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 6, color: 'var(--muted)', fontSize: 12 }}>WAL / ghi gần nhất</div>
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', ...mono, fontSize: 11 }}>
            <tbody>
              {reg.wal.map((wl, i) => {
                const [t, tone] = WS_TXT[wl[2]];
                return (
                  <tr key={wl[0] + i} style={{ borderTop: '1px solid var(--line-2)' }}>
                    <td style={{ padding: '2px 2px', width: 46 }}>{wl[0]}</td>
                    <td style={{ padding: '2px 2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{wl[1]}</td>
                    <td style={{ padding: '2px 2px', width: 96, color: `var(--c-${tone})`, whiteSpace: 'nowrap', fontFamily: 'var(--hand)', fontSize: 12 }}>{t}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Html>
    </Box>
  );
}

function GeoView({ s }: { s: S }) {
  const on = (k: string) => s.shown.includes(k);
  const p = s.panel;
  return (
    <>
      {on('dns') && s.routeA && <Wire from={[330, 160]} to={[305, 160]} tone={s.routeA} arrow="end" active />}
      {on('dns') && s.routeB && <Wire from={[630, 160]} to={[655, 160]} tone={s.routeB} arrow="end" active />}
      {on('dns') && <Wire from={[480, 100]} to={[480, 118]} tone="dns" arrow="end" />}
      {on('wit') && <Wire from={[330, 380]} to={[305, 380]} tone={s.a.dead || s.link.cut ? 'danger' : 'dns'} dashed={s.a.dead || s.link.cut} />}
      {on('wit') && <Wire from={[630, 380]} to={[655, 380]} tone="dns" />}
      {on('link') && <Wire from={[305, 424]} to={[655, 424]} tone={s.link.tone} dashed={s.link.cut} arrow={s.link.cut ? 'none' : 'end'} active={!s.link.cut} />}
      {on('users') && (
        <Box x={330} y={50} w={300} h={50} title={`Người dùng · ${fmt(E.dau / 1e6)} triệu DAU`} sub="60% VN · 40% Nhật/Hàn" tone="app" />
      )}
      {on('dns') && <Box x={330} y={118} w={300} h={64} title="Geo-DNS / global LB" sub={s.dns.v} tone={s.dns.tone} active={s.dns.tone === 'ok'} />}
      <RegionBox name="Region A · Singapore" sub="3 AZ" at={RA} reg={s.a} on={on('a')} />
      <RegionBox name="Region B · Tokyo" sub="3 AZ" at={RB} reg={s.b} on={on('b')} />
      {on('wit') && <Box x={330} y={356} w={300} h={50} title="Region C · trọng tài" sub={s.wit.v} tone={s.wit.tone} />}
      {p && (
        <Html x={330} y={188} w={300} h={160}>
          <div style={{ ...card(p.tone), padding: '3px 10px', fontSize: 12.5, lineHeight: 1.3 }}>
            <b>{p.title}</b>
            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', marginTop: 2 }}>
              <tbody>
                {p.rows.map((rw, i) => (
                  <tr key={rw[0] + i} style={{ borderTop: '1px solid var(--line-2)' }}>
                    <td style={{ padding: '1px 2px', width: 98, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{rw[0]}</td>
                    <td style={{ padding: '1px 2px', color: `var(--c-${rw[2]})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{rw[1]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ marginTop: 2, color: 'var(--muted)', fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.foot}</div>
          </div>
        </Html>
      )}
      {on('link') && <Packet key="link" x={480} y={424} layers={[{ text: s.link.v, tone: s.link.tone }]} />}
    </>
  );
}

function ConfView({ topo, n }: { topo: Topo; n: number }) {
  const c = CONF[topo];
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '5px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  const rows: [CRow, number][] = [];
  c.stages.forEach((cs, i) => cs.rows.forEach((rw) => rows.push([rw, i])));
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <b>{c.head}</b>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 130 }}>Lúc / tình huống</th>
              <th style={{ ...th, width: 230 }}>Region A · Singapore</th>
              <th style={{ ...th, width: 250 }}>Region B · Tokyo</th>
              <th style={th}>Kết quả</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([rw, i], k) => (
              <tr
                key={k}
                style={{
                  opacity: i < n ? 1 : 0.12,
                  background: i === n - 1 ? 'color-mix(in srgb, var(--c-dns) 10%, transparent)' : undefined,
                }}
              >
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 11.5 }}>{rw[0]}</td>
                <td style={td}>{rw[1]}</td>
                <td style={td}>{rw[2]}</td>
                <td style={{ ...td, fontWeight: 700, color: `var(--c-${rw[4]})` }}>{rw[3]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {n >= 4 && <div style={{ ...card('ok'), marginTop: 10, fontSize: 14 }}>{c.verdict}</div>}
    </Html>
  );
}

const DRILL = [
  ['DNS', 'khách theo sau 60 s', '18% bám IP cũ 9 phút', 'JVM networkaddress.cache.ttl=30; chuyển sang anycast'],
  ['Công suất B', '60 API sẵn sàng', 'chỉ 24, autoscale hết quota', 'capacity reservation, test tải B mỗi tháng'],
  ['Bí mật, cấu hình', 'có ở cả hai region', 'secret thanh toán chỉ ở A', 'replicate Secrets Manager, kiểm trong CI'],
  ['Runbook', 'làm theo trong 5 phút', 'lệnh cũ, sai tên cluster', 'runbook là script, chạy trong diễn tập'],
  ['Phát hiện', '30 s', 'alert gửi vào kênh ở region A', 'pager và dashboard ở region C'],
  ['RTO tổng', '≤ 5 phút', '41 phút', 'lần 2: 3 phút 40 s'],
];

function DrillView() {
  const th: CSSProperties = { textAlign: 'left', padding: '3px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '5px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <b>Game day #1</b> <span style={{ color: 'var(--muted)' }}>· chặn traffic tới Singapore lúc 03:00, đo bằng đồng hồ thật</span>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 130 }}>Kiểm</th>
              <th style={{ ...th, width: 170 }}>Mục tiêu</th>
              <th style={{ ...th, width: 230 }}>Đo được lần 1</th>
              <th style={th}>Sửa</th>
            </tr>
          </thead>
          <tbody>
            {DRILL.map((d) => (
              <tr key={d[0]}>
                <td style={{ ...td, fontWeight: 700 }}>{d[0]}</td>
                <td style={td}>{d[1]}</td>
                <td style={{ ...td, color: 'var(--c-danger)' }}>{d[2]}</td>
                <td style={{ ...td, color: 'var(--c-ok)' }}>{d[3]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ ...card('ok'), marginTop: 10, fontSize: 14 }}>
        Quy tắc: failover chưa diễn tập = failover không có. Đo RTO/RPO thật, ghi vào postmortem, lặp lại mỗi quý.
      </div>
    </Html>
  );
}

const COST = [
  ['Region A', `${E.apiPerRegion} API + PG primary/2 standby + Kafka + Redis`, 42000],
  ['Region B', 'giống hệt A, chạy nóng (gánh được 100%)', 42000],
  ['Region C', 'etcd 1 member + controller + pager', 600],
  ['Truyền liên region', `~${fmt(E.crossGBday)} GB/ngày × $0,09/GB`, Math.round(E.crossUsd)],
  ['Global LB / anycast', 'Global Accelerator + health check', 900],
  ['Diễn tập', '1 ngày × 6 kỹ sư mỗi quý (quy ra tháng)', 2000],
] as const;
const COST_SUM = COST.reduce((x, c) => x + c[2], 0);

const TRADE = [
  ['Active-passive async', 'Đơn giản, không xung đột', 'RPO = lag; ghi từ xa +70 ms; B ít việc', 'Mặc định'],
  ['Sync giữa region', 'RPO = 0', 'Mỗi commit +70 ms; mạng chập thì A đứng', 'Sổ cái nhỏ, ghi ít'],
  ['Home region', 'Không xung đột, ghi gần, ảnh hưởng 50%', 'Bảng home, saga cho giao dịch chéo', 'Ghi từ xa quá chậm, user gắn vùng'],
  ['LWW', 'Không từ chối ghi', 'Mất cập nhật lặng lẽ, phụ thuộc đồng hồ', 'Hồ sơ, cài đặt'],
  ['CRDT', 'Gộp không mất', 'Không giữ bất biến; kiểu dữ liệu hạn chế', 'Giỏ, like, presence'],
  ['Failover tự động + fencing', 'RTO ~2 phút, không split-brain', 'Có thể failover nhầm khi chỉ đứt mạng', 'Mặc định, có chặn khi lag > RPO'],
  ['Failover bằng người', 'Đọc được tình huống mập mờ', 'RTO ~15–20 phút', 'Khi lag lớn, tín hiệu mâu thuẫn'],
];

function CostView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '2px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '3px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={50} w={930} h={392}>
      {n === 1 ? (
        <div style={card('dns')}>
          <b>Chi phí ước tính mỗi tháng</b> <span style={{ color: 'var(--muted)' }}>(on-demand, số tròn để so sánh)</span>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4, fontSize: 14 }}>
            <tbody>
              {COST.map((c) => (
                <tr key={c[0]}>
                  <td style={{ ...td, width: 160 }}>{c[0]}</td>
                  <td style={td}>{c[1]}</td>
                  <td style={{ ...td, textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 12.5 }}>${fmt(c[2])}</td>
                  <td style={{ ...td, width: 200 }}>
                    <div style={{ height: 10, width: `${(c[2] / 42000) * 100}%`, background: 'var(--c-dns)', opacity: 0.6, borderRadius: 5, marginTop: 4 }} />
                  </td>
                </tr>
              ))}
              <tr>
                <td style={{ ...td, fontWeight: 700 }}>Tổng</td>
                <td style={td}>so với 1 region: ×{dec(COST_SUM / 42000)}</td>
                <td style={{ ...td, textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 12.5, fontWeight: 700 }}>${fmt(COST_SUM)}</td>
                <td style={{ ...td, fontWeight: 700 }}>1 lần sập 4 h ≈ ${fmt(E.outageUsd / 1e6)}M</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ ...card('dns'), padding: '4px 10px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
            <thead>
              <tr>
                <th style={th}>Lựa chọn</th>
                <th style={th}>Được</th>
                <th style={th}>Mất</th>
                <th style={th}>Khi nào</th>
              </tr>
            </thead>
            <tbody>
              {TRADE.map((t) => (
                <tr key={t[0]}>
                  <td style={{ ...td, fontWeight: 700 }}>{t[0]}</td>
                  <td style={td}>{t[1]}</td>
                  <td style={td}>{t[2]}</td>
                  <td style={td}>{t[3]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Html>
  );
}

const PV = [
  ['RPO, RTO trước tiên', 'Hỏi lại: mất bao nhiêu giây dữ liệu, đứng bao lâu là chấp nhận được, cho từng loại dữ liệu.'],
  ['Số ghi mất ≈ lag × tốc độ ghi', `Async ${dec(E.lagN)} s × ${fmt(E.writePeak)}/s ≈ ${fmt(E.lagN * E.writePeak)} ghi. Sync thì +${E.rtt} ms mỗi commit.`],
  ['RTO là tổng các phần', 'Phát hiện 30 s + rào 12 s + quyết định + promote 20 s + DNS 60 s. Người quyết: +15 phút.'],
  ['Split-brain và fencing', 'Trọng tài ở region thứ ba, lease TTL, epoch tăng mỗi lần đổi chủ, primary cũ được hard-fence và xác minh ngừng ghi.'],
  ['Chỉ đứt mạng thì sao', 'A còn sống: failover nhầm vứt dữ liệu; không fencing là hai primary.'],
  ['Active-active', 'LWW mất cập nhật, CRDT không giữ bất biến, home region tránh xung đột.'],
  ['Sau failover', 'Read-your-writes bằng LSN, đối soát với cổng thanh toán, failback có kế hoạch.'],
  ['Diễn tập', 'Game day mỗi quý: DNS cache, công suất, bí mật, runbook.'],
];

function PvView() {
  return (
    <Html x={15} y={50} w={930} h={392}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {PV.map((p, i) => (
          <div key={p[0]} style={{ ...card('dns'), fontSize: 14, padding: '4px 10px' }}>
            <b>
              {i + 1}. {p[0]}
            </b>
            <div>{p[1]}</div>
          </div>
        ))}
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const topo = parseTopo(inputs.topo);
  return (
    <Stage label="Chạy hai region và failover">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'naive' && <NaiveView n={s.naive} />}
      {s.view === 'geo' && <GeoView s={s} />}
      {s.view === 'conf' && <ConfView topo={topo} n={s.conf} />}
      {s.view === 'drill' && <DrillView />}
      {s.view === 'cost' && <CostView n={s.cost} />}
      {s.view === 'pv' && <PvView />}
      <Html x={10} y={448} w={940} h={50}>
        <div style={{ display: 'flex', gap: 8, height: '100%' }}>
          <Tile label="Lag replication" s={s.tiles.lag} />
          <Tile label="RPO (mất)" s={s.tiles.rpo} />
          <Tile label="RTO" s={s.tiles.rto} />
          <Tile label="Người dùng lỗi" s={s.tiles.err} />
          <Tile label="Primary / epoch" s={s.tiles.prim} />
        </div>
      </Html>
      <Html x={10} y={502} w={940} h={34}>
        <div
          style={{
            borderTop: '1.5px dashed var(--line-2)',
            paddingTop: 4,
            fontSize: 15,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            color: s.status.tone === 'muted' ? 'var(--text)' : `var(--c-${s.status.tone})`,
          }}
        >
          {s.status.v}
        </div>
      </Html>
    </Stage>
  );
}

/* ================================================================
   Giải thích
   ================================================================ */

function Explain() {
  const ex = outcome('passive', 'auto', 'region', false);
  const exMan = outcome('passive', 'manual', 'region', false);
  return (
    <>
      <h2>Yêu cầu &amp; SLO</h2>
      <p>
        Sàn thương mại điện tử {fmt(E.dau / 1e6)} triệu DAU, khách ở VN (gần Singapore) và Nhật/Hàn (gần Tokyo). Mọi thứ đang ở một region với 3 AZ.
        Yêu cầu: khi mất <b>cả region</b>, hệ thống bán hàng lại trong vài phút và mất ít dữ liệu nhất có thể.
      </p>
      <ul>
        <li>
          <b>RPO</b> (mất tối đa bao nhiêu dữ liệu, đo bằng thời gian): ≤ {E.rpoBudget} s cho đơn hàng. Sổ cái cần replication đồng bộ hoặc nguồn bền vững độc lập để đạt RPO 0; đối soát PSP giúp khôi phục có kiểm chứng, không bảo đảm tự lấy lại mọi dữ liệu nội bộ.
        </li>
        <li>
          <b>RTO</b> (đứng tối đa bao lâu): ≤ 5 phút.
        </li>
        <li>Sẵn sàng 99,95%; đọc p99 ≤ 200 ms ở cả hai vùng địa lý.</li>
      </ul>

      <h2>Ước lượng</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
            <th>Hệ quả</th>
          </tr>
        </thead>
        <tbody>
          {EST_ROWS.map((row) => (
            <tr key={row.what}>
              <td>{row.what}</td>
              <td>
                <code>{row.calc}</code>
              </td>
              <td>{row.val}</td>
              <td>{row.so}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Hai con số quyết định: <b>số ghi có thể mất ≈ thời gian lag × tốc độ ghi</b>, và <b>giá của sync = RTT giữa hai region cho mỗi commit</b>.
        Mọi lựa chọn sau đó là cách đứng giữa hai con số này.
      </p>

      <h2>Thiết kế ngây thơ và chỗ gãy</h2>
      <ul>
        <li>
          <b>Chỉ multi-AZ</b>: chịu được mất một AZ, nhưng mất region thì đứng tới khi cloud sửa xong (vài giờ ≈ ${fmt(E.outageUsd / 1e6)} triệu
          doanh thu).
        </li>
        <li>
          <b>Backup mỗi đêm sang region khác</b>: RPO tới 24 h, RTO ~{dec(E.naiveRtoS / 3600)} h (khôi phục {E.dbTB} TB). Backup vẫn cần để chống
          xoá nhầm, vì replica sẽ sao chép cả lệnh xoá nhầm, nhưng backup không phải DR.
        </li>
        <li>
          <b>Script "ping lỗi thì promote"</b>: một điểm đo, không trọng tài, không rào. Khi chỉ đứt mạng, script tạo ra hai primary.
        </li>
      </ul>

      <h2>Kiến trúc</h2>
      <ol>
        <li>
          <b>Region B</b> giống hệt A (Terraform cùng mã), đủ công suất gánh 100%. Postgres streaming replication async; Kafka MirrorMaker 2; S3
          cross-region replication; Redis không replicate, làm ấm bằng traffic.
        </li>
        <li>
          Trong region: <code>synchronous_standby_names = 'ANY 1 (…)'</code> sang AZ khác. Giữa region: async.
        </li>
        <li>
          <b>Geo-DNS</b> theo độ trễ có health check (TTL {E.ttl} s), hoặc <b>anycast</b> (Global Accelerator) để chuyển trong ~30 s mà không phụ
          thuộc cache DNS.
        </li>
        <li>
          <b>Region C</b> làm trọng tài: etcd 3 member (A, B, C), failover controller, pager và dashboard. Primary giữ lease{' '}
          <code>/db/leader</code> TTL 10 s; mỗi lần đổi primary tăng <b>epoch</b>.
        </li>
      </ol>

      <h2>Đi sâu 1: mô hình ghi</h2>
      <table>
        <thead>
          <tr>
            <th>Mô hình</th>
            <th>Ghi ở đâu</th>
            <th>Xung đột</th>
            <th>Mất region</th>
            <th>Hợp với</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Active-passive</td>
            <td>Chỉ A (Tokyo forward, +70 ms)</td>
            <td>Không</td>
            <td>Promote B, mất đuôi lag</td>
            <td>Mặc định</td>
          </tr>
          <tr>
            <td>Home region</td>
            <td>Region home của user</td>
            <td>Không (một nơi ghi mỗi user)</td>
            <td>50% user ảnh hưởng, dời home</td>
            <td>User gắn vùng, ghi từ xa quá chậm</td>
          </tr>
          <tr>
            <td>LWW</td>
            <td>Mọi nơi</td>
            <td>ts lớn thắng, mất lặng lẽ, phụ thuộc đồng hồ</td>
            <td>Chỉ đổi DNS</td>
            <td>Dữ liệu ghi đè được</td>
          </tr>
          <tr>
            <td>CRDT</td>
            <td>Mọi nơi</td>
            <td>Tự gộp (OR-Set, PN-counter)</td>
            <td>Chỉ đổi DNS</td>
            <td>Giỏ, like, presence; không cho số dư</td>
          </tr>
        </tbody>
      </table>
      <p>
        Read-your-writes khi đọc từ replica: cookie giữ LSN của lần ghi cuối; replica chưa replay tới (<code>pg_last_wal_replay_lsn()</code>) thì
        đọc primary hoặc chờ tối đa 200 ms.
      </p>

      <h2>Đi sâu 2: RTO tách thành từng phần</h2>
      <table>
        <thead>
          <tr>
            <th>Phần</th>
            <th>Tự động + fencing</th>
            <th>Người quyết</th>
          </tr>
        </thead>
        <tbody>
          {ex.parts.map((pp, i) => (
            <tr key={pp[0]}>
              <td>{pp[0]}</td>
              <td>
                {dur(pp[1])} ({pp[2]})
              </td>
              <td>{exMan.parts[i] ? `${dur(exMan.parts[i][1])} (${exMan.parts[i][2]})` : '—'}</td>
            </tr>
          ))}
          <tr>
            <td>
              <b>Tổng</b>
            </td>
            <td>
              <b>{dur(ex.rto)}</b>
            </td>
            <td>
              <b>{dur(exMan.rto)}</b>
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Muốn giảm RTO: anycast thay DNS (−30 s), health check dày hơn (đổi lại dễ báo nhầm), giữ B nóng sẵn. Muốn giảm RPO: giảm lag (theo dõi{' '}
        <code>replay_lag</code>, tránh job ghi khổng lồ), hoặc sync cho đúng loại dữ liệu cần.
      </p>

      <h2>Đi sâu 3: split-brain và fencing</h2>
      <p>
        Từ phía B, "A chết" và "đường tới A đứt" trông giống hệt nhau. Nếu B lên primary trong khi A vẫn nhận ghi, ta có hai lịch sử không gộp
        được. Ba lớp phòng thủ:
      </p>
      <ul>
        <li>
          <b>Trọng tài ở nơi thứ ba</b>: quyết định cần đa số (2/3). Bên bị cô lập luôn là thiểu số.
        </li>
        <li>
          <b>Lease gắn leader key</b>: HA manager phải quản lý acquire/renew/demote. Hết TTL chưa chứng minh primary cũ đã ngừng ghi:
          agent có thể bị pause, và default read-only có thể bị session đổi lại. B chỉ promote sau khi watchdog/STONITH xác nhận fencing.
        </li>
        <li>
          <b>Epoch / fencing token</b>: tăng mỗi lần đổi chủ (transaction so-và-đặt trong etcd); mọi lần ghi và sự kiện mang epoch; nơi nhận từ chối
          epoch cũ. Node từng là primary khởi động lại phải hỏi trọng tài trước.
        </li>
      </ul>
      <p>
        Code ứng dụng gọi Patroni thay vì tự thực hiện bầu chủ bằng vài lệnh etcd. Hàm fencer là adapter tới control plane độc lập: phải
        xác nhận máy/DB cũ không thể nhận ghi, không chỉ gửi yêu cầu dừng. Patroni cần cấu hình watchdog required và các timeout phù hợp.
        Mốc fencing 12 s, lag và RTO trong hình là giả định đã diễn tập, không phải bảo đảm chỉ từ TTL 10 s.
      </p>

      <h2>Kịch bản lỗi</h2>
      <ul>
        <li>
          <b>Region chết hẳn</b>: tự động + fencing ≈ {dur(ex.rto)}, mất {fmt(ex.lost)} ghi (lag {dec(E.lagN)} s).
        </li>
        <li>
          <b>Chỉ đứt mạng</b>: tự động thì failover nhầm (mất thêm 10 s ghi trước khi A tự rào); không fencing thì split-brain; người quyết thì có
          thể chọn không failover.
        </li>
        <li>
          <b>Lag vọt lên {E.lagSpike} s</b> (job ghi khổng lồ, replica thiếu IO): controller không tự failover khi lag &gt; RPO, gọi người. Đánh đổi
          RTO lấy RPO một cách có chủ đích.
        </li>
        <li>
          <b>A sống lại</b>: không fencing thì A khởi động là primary (zombie). Có fencing: A chỉ đọc, <code>pg_rewind</code>, làm replica, rồi
          switchover có kế hoạch.
        </li>
        <li>
          <b>Retry storm sau failover</b>: mọi client thử lại cùng lúc vào B vừa lên, cache lạnh. Retry có jitter, giới hạn tốc độ ở edge, làm ấm
          cache B bằng traffic đọc thường ngày.
        </li>
      </ul>

      <h2>Chi phí &amp; đánh đổi</h2>
      <p>
        ≈ ${fmt(COST_SUM)}/tháng, gấp ~{dec(COST_SUM / 42000)} lần một region. Một lần sập 4 giờ ≈ ${fmt(E.outageUsd / 1e6)} triệu doanh thu.
      </p>
      <table>
        <thead>
          <tr>
            <th>Lựa chọn</th>
            <th>Được</th>
            <th>Mất</th>
            <th>Khi nào</th>
          </tr>
        </thead>
        <tbody>
          {TRADE.map((t) => (
            <tr key={t[0]}>
              <td>{t[0]}</td>
              <td>{t[1]}</td>
              <td>{t[2]}</td>
              <td>{t[3]}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Nói "chúng tôi có replica ở region khác nên RPO = 0". Async thì RPO = lag, và lag tăng đúng lúc hệ thống bận nhất.</li>
        <li>Mỗi region chỉ đủ 50% công suất. Khi một bên chết, bên kia sập theo vì quá tải.</li>
        <li>Failover tự động không có trọng tài thứ ba và không có fencing.</li>
        <li>Tự động failback khi A sống lại.</li>
        <li>Pager, dashboard, secret, runbook chỉ nằm ở region chính.</li>
        <li>Tin TTL của DNS: nhiều client giữ IP cũ lâu hơn nhiều.</li>
        <li>Dùng LWW cho số dư hoặc tồn kho.</li>
        <li>Chưa bao giờ diễn tập.</li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# Lag replication tại primary và tại replica
psql -h db-a -c "SELECT application_name, sync_state, replay_lag FROM pg_stat_replication;"
psql -h db-b -c "SELECT now() - pg_last_xact_replay_timestamp() AS last_replayed_xact_age, pg_last_wal_replay_lsn();"

# Ai đang giữ lease, epoch hiện tại
etcdctl get /db/leader /db/epoch
etcdctl lease timetolive $(etcdctl get /db/leader -w json | jq '.kvs[0].lease')

# Bản ghi DNS và TTL client đang thấy
dig +noall +answer api.shop.vn
dig @8.8.8.8 +noall +answer api.shop.vn

# Mô phỏng đứt mạng (chỉ trên lab!): chặn A khỏi B và C
iptables -A OUTPUT -d 10.20.0.0/16 -j DROP    # dải mạng Tokyo
iptables -A OUTPUT -d 10.30.0.0/16 -j DROP    # dải mạng region C

# Tạo lag giả: dừng replay ở B rồi bật lại
psql -h db-b -c "SELECT pg_wal_replay_pause();"
psql -h db-b -c "SELECT pg_wal_replay_resume();"

# Tải ghi khi diễn tập
k6 run -e BASE=https://api.shop.vn --vus 200 --duration 10m checkout.js`}</code>
      </pre>

      <h2>Nếu phỏng vấn</h2>
      <ul>
        {PV.map((pp) => (
          <li key={pp[0]}>
            <b>{pp[0]}</b>: {pp[1]}
          </li>
        ))}
      </ul>

      <h2>Bài tập tự làm</h2>
      <p>
        Dùng Docker Compose dựng hai "region" (hai mạng Docker): Postgres primary và replica streaming async, etcd 3 node (một node ở mạng thứ
        ba), một API nhỏ ghi đơn hàng kèm epoch. Dùng Patroni có watchdog và adapter fencing đã kiểm chứng; thử cả tình huống agent bị pause
        để thấy vì sao callback chuyển read-only chưa đủ. Chạy k6 ghi liên tục rồi: (1) <code>docker stop</code> cả "region" A, (2) chỉ ngắt mạng giữa hai mạng Docker. Đo RTO và số đơn
        mất trong mỗi trường hợp, rồi tắt fencing và chứng minh có hai primary. Cuối cùng làm failback bằng <code>pg_rewind</code>.
      </p>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/database/replication">Replication</a>, <a href="/courses/database/wal-recovery">WAL và khôi phục</a>,{' '}
          <a href="/courses/distributed-systems/cap-consistency">CAP và mức nhất quán</a>.
        </li>
        <li>
          <a href="/courses/distributed-systems/raft">Raft</a>, <a href="/courses/distributed-systems/distributed-lock">Distributed lock</a>,{' '}
          <a href="/courses/distributed-systems/clocks-ordering">Đồng hồ và thứ tự</a>.
        </li>
        <li>
          <a href="/courses/networking/dns">DNS</a>, <a href="/courses/networking/load-balancing">Load balancing</a>,{' '}
          <a href="/courses/scalability-reliability/cdn">CDN</a>.
        </li>
        <li>
          <a href="/courses/scalability-reliability/saga">Saga</a>, <a href="/courses/distributed-systems/transactional-outbox">Transactional outbox</a>,{' '}
          <a href="/courses/api-security/idempotency-key">Idempotency key</a>, <a href="/courses/infrastructure-devops/slo-alerting">SLO và cảnh báo</a>.
        </li>
        <li>
          Cùng chặng: <a href="/courses/capstone/ad-click-aggregation">Đếm click quảng cáo</a>,{' '}
          <a href="/courses/capstone/distributed-scheduler">Bộ lập lịch phân tán</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'multi-region-failover',
  section: 'capstone',
  order: 935,
  level: 'Senior',
  title: 'Chạy hai region: một region mất điện lúc cao điểm',
  short: 'Active-passive vs active-active, RPO/RTO, xung đột ghi và chuyển DNS',
  summary:
    'Region chính sập: replication bất đồng bộ mất bao nhiêu dữ liệu, failover tự động hay tay, split-brain, ghi hai nơi gây xung đột, định tuyến theo người dùng và diễn tập failover.',
  code: [
    { name: 'ctl', lang: 'go', source: '', variants: CTL, caption: 'Controller gọi Patroni sau hard fencing, read-your-writes bằng pg_lsn, home region' },
    { name: 'failover.sql', lang: 'sql', source: SQL, caption: 'PostgreSQL: sync trong region, đo lag, rào, promote, failback' },
  ],
  inputs: [
    {
      key: 'topo',
      label: 'Đi sâu 1: mô hình ghi',
      type: 'select',
      options: [
        { value: 'passive', label: 'Active-passive, async' },
        { value: 'home', label: 'Active-active, home region' },
        { value: 'lww', label: 'Active-active, LWW' },
        { value: 'crdt', label: 'Active-active, CRDT' },
      ],
    },
    {
      key: 'failover',
      label: 'Đi sâu 2: cách failover',
      type: 'select',
      options: [
        { value: 'auto', label: 'Tự động + fencing đã xác minh' },
        { value: 'manual', label: 'Người quyết' },
        { value: 'nofence', label: 'Tự động, không fencing' },
      ],
    },
    {
      key: 'fault',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'region', label: 'Region A chết hẳn' },
        { value: 'partition', label: 'Chỉ đứt mạng A ↔ B, C' },
      ],
    },
    { key: 'spike', label: 'Lag replication vọt lên 30 s', type: 'toggle', hint: 'job cập nhật giá chạy ngay trước sự cố' },
  ],
  defaults: { topo: 'passive', failover: 'auto', fault: 'region', spike: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Primary / nhận ghi' },
    { tone: 'net', label: 'Replica / replication' },
    { tone: 'dns', label: 'DNS, trọng tài, bước hiện tại' },
    { tone: 'kernel', label: 'Đang chờ, kẹt, cảnh báo' },
    { tone: 'ok', label: 'Đã chuyển xong, an toàn' },
    { tone: 'danger', label: 'Chết, mất dữ liệu, split-brain' },
  ],
};

export default lesson;
