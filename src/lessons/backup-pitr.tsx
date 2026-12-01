import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'pitr' | 'dump' | 'replica' | 'delayed';
type Where = 'pm' | 'mr' | 'pr' | 'rp';
type PhaseSt = 'todo' | 'run' | 'done' | 'fail';

interface Line {
  t: string;
  tone?: Tone;
}

interface NodeV {
  title: string;
  sub: string;
  big: string;
  bigTone: Tone;
  line: string;
  lineTone?: Tone;
  tone: Tone;
  active?: boolean;
  dim?: boolean;
  dashed?: boolean;
}

interface S {
  phase: string;
  /** Giờ tính từ 00:00 ngày 29/11 (hôm qua). */
  now: number;
  incident: boolean;
  detect: boolean;
  target: boolean;
  /** Replica: đã áp dụng WAL tới thời điểm nào (giờ). */
  applied: number | null;
  /** PITR: WAL đã archive tới (giờ). */
  walTo: number | null;
  /** Máy khôi phục / delayed replica đã phát lại tới (giờ), tính từ `restoredFrom`. */
  restored: { from: number; to: number } | null;
  /** Các bản backup đã có (giờ bắt đầu). */
  backups: number[];
  p: NodeV;
  m: NodeV | null;
  r: NodeV;
  flow: Where[];
  pkt: { text: string; at: Where; tone: Tone; visible: boolean };
  term: { title: string; lines: Line[] };
  rpo: { label: string; v: string; tone: Tone } | null;
  rto: { label: string; v: string; tone: Tone } | null;
  phases: { name: string; min: number; st: PhaseSt }[];
}

const SH = `# ===== Mỗi đêm 02:00: backup =====
pgbackrest --stanza=shop --type=full --process-max=8 backup
# thủ công tương đương: pg_basebackup -D /backup/base -Ft -z -X stream -c fast
pg_dump -Fc -f /backup/shop-$(date +%F).dump shop        # cách logical

# ===== Sự cố: tìm đúng giao dịch =====
grep 'statement: DELETE FROM orders' /var/log/postgresql/postgresql-*.log
pg_waldump -p /var/lib/postgresql/17/main/pg_wal --start=6E/5C000000 | grep 48213377
psql -c "SELECT pg_switch_wal();"          # đẩy segment chứa DELETE lên kho ngay

# ===== Khôi phục ra máy MỚI, không đụng primary =====
pgbackrest --stanza=shop --pg1-path=/srv/pg-restore \\
  --type=xid --target=48213377 --target-exclusive --target-action=pause restore
pg_ctl -D /srv/pg-restore -o "-p 5433 -c archive_mode=off" start
tail -f /srv/pg-restore/log/postgresql-*.log    # đợi "recovery stopping before commit"

# ===== Kiểm tra rồi chép phần bị xoá về primary =====
psql -p 5433 -d shop -c "SELECT count(*), max(created_at) FROM orders"
psql -p 5433 -d shop -c "\\copy orders TO '/tmp/orders.csv' CSV"
psql -h primary -d shop -c "CREATE TABLE orders_restored (LIKE orders)"
psql -h primary -d shop -c "\\copy orders_restored FROM '/tmp/orders.csv' CSV"
psql -h primary -d shop -c "INSERT INTO orders SELECT * FROM orders_restored ON CONFLICT (id) DO NOTHING"

# ===== Các đường khác =====
pg_restore -d shop_side -t orders /backup/shop-2026-11-30.dump   # từ pg_dump
psql -h replica-delayed -c "SELECT pg_wal_replay_pause();"        # delayed replica
`;

const CONF = `# ===== Primary: archive WAL liên tục =====
wal_level = replica
archive_mode = on
archive_command = 'pgbackrest --stanza=shop archive-push %p'
#archive_library = 'basic_archive'   # PG15+: thay cho archive_command
archive_timeout = 60s                # segment 16 MB chưa đầy vẫn đóng sau 60 s
log_min_duration_statement = 1s      # lệnh chạy lâu (DELETE 41 s) được ghi log
log_line_prefix = '%m [%p] %u@%d xid=%x '

# ===== Máy khôi phục (pgBackRest ghi vào postgresql.auto.conf) =====
restore_command = 'pgbackrest --stanza=shop archive-get %f "%p"'
recovery_target_xid = '48213377'     # hoặc recovery_target_time = '...'
recovery_target_inclusive = off      # dừng TRƯỚC giao dịch đó
recovery_target_action = 'pause'     # dừng lại, chỉ cho đọc, chờ kiểm tra
# + file rỗng recovery.signal trong data directory

# ===== Delayed replica =====
primary_conninfo = 'host=10.0.1.10 user=replicator'
recovery_min_apply_delay = '1h'      # nhận WAL ngay, áp dụng commit sau 1 giờ
# + file rỗng standby.signal
`;

function lineOf(src: string, needle: string, from = 1) {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const sh = (a: string, b?: string) => (b ? `pitr.sh:${lineOf(SH, a)}-${lineOf(SH, b, lineOf(SH, a))}` : `pitr.sh:${lineOf(SH, a)}`);
const cf = (a: string, b?: string) =>
  b ? `postgresql.conf:${lineOf(CONF, a)}-${lineOf(CONF, b, lineOf(CONF, a))}` : `postgresql.conf:${lineOf(CONF, a)}`;

const CHECK: CodeFile['variants'] = {
  go: {
    file: 'backupcheck.go',
    source: `// backupcheck.go: CronJob mỗi 15 phút, báo động khi backup hoặc WAL archive quá hạn
type repoInfo []struct {
	Backup []struct {
		Label     string
		Timestamp struct{ Stop int64 }
	}
}

func Check(ctx context.Context, db *pgxpool.Pool, alert func(string)) error {
	out, err := exec.CommandContext(ctx, "pgbackrest", "--stanza=shop", "--output=json", "info").Output() «info»
	var info repoInfo «info»
	if err != nil || json.Unmarshal(out, &info) != nil || len(info) == 0 || len(info[0].Backup) == 0 { «info»
		alert("không đọc được backup nào trong kho") «alert»
		return err
	}
	last := info[0].Backup[len(info[0].Backup)-1] // mới nhất nằm cuối «age»
	if age := time.Since(time.Unix(last.Timestamp.Stop, 0)); age > 26*time.Hour { «age»
		alert(fmt.Sprintf("backup %s đã %s tuổi (> 26h)", last.Label, age.Round(time.Minute))) «alert»
	}
	var okAt, failAt *time.Time «archiver»
	err = db.QueryRow(ctx, "SELECT last_archived_time, last_failed_time FROM pg_stat_archiver"). «archiver»
		Scan(&okAt, &failAt) «archiver»
	if err != nil {
		return err
	}
	if okAt == nil || time.Since(*okAt) > 5*time.Minute { // DB bận + archive_timeout 60s «archiver»
		alert("WAL không được archive trong 5 phút") «alert»
	}
	if failAt != nil && (okAt == nil || failAt.After(*okAt)) { «archiver»
		alert("archive_command đang lỗi: xem pg_stat_archiver.last_failed_wal") «alert»
	}
	return nil
}
`,
  },
  node: {
    file: 'backupcheck.ts',
    source: `// backupcheck.ts: chạy mỗi 15 phút, báo động khi backup hoặc WAL archive quá hạn
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Pool } from "pg";

const run = promisify(execFile);
const HOUR = 3_600_000;

export async function check(db: Pool, alert: (msg: string) => Promise<void>) {
  const { stdout } = await run("pgbackrest", ["--stanza=shop", "--output=json", "info"]); «info»
  const backups: { label: string; timestamp: { stop: number } }[] = JSON.parse(stdout)[0]?.backup ?? []; «info»
  const last = backups.at(-1); // mới nhất nằm cuối «age»
  if (!last) return alert("không có backup nào trong kho"); «alert»
  const age = Date.now() - last.timestamp.stop * 1000; «age»
  if (age > 26 * HOUR) await alert(\`backup \${last.label} đã \${(age / HOUR).toFixed(1)} giờ tuổi\`); «age,alert»

  const { rows: [a] } = await db.query( «archiver»
    "SELECT last_archived_time, last_failed_time FROM pg_stat_archiver"); «archiver»
  if (!a.last_archived_time || Date.now() - a.last_archived_time.getTime() > 5 * 60_000) «archiver»
    await alert("WAL không được archive trong 5 phút"); «alert»
  if (a.last_failed_time && (!a.last_archived_time || a.last_failed_time > a.last_archived_time)) «archiver»
    await alert("archive_command đang lỗi: xem last_failed_wal"); «alert»
}
`,
  },
  java: {
    file: 'BackupCheck.java',
    source: `// BackupCheck.java: chạy mỗi 15 phút, báo động khi backup hoặc WAL archive quá hạn
@Component
class BackupCheck {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final Alerts alerts;

    BackupCheck(JdbcTemplate jdbc, ObjectMapper json, Alerts alerts) {
        this.jdbc = jdbc; this.json = json; this.alerts = alerts;
    }

    @Scheduled(fixedDelay = 15, timeUnit = TimeUnit.MINUTES)
    void check() throws IOException {
        Process p = new ProcessBuilder("pgbackrest", "--stanza=shop", "--output=json", "info").start(); «info»
        JsonNode backups = json.readTree(p.getInputStream()).path(0).path("backup"); «info»
        if (backups.isEmpty()) { alerts.fire("không có backup nào trong kho"); return; } «alert»
        JsonNode last = backups.get(backups.size() - 1); // mới nhất nằm cuối «age»
        Instant stop = Instant.ofEpochSecond(last.path("timestamp").path("stop").asLong()); «age»
        long hours = Duration.between(stop, Instant.now()).toHours(); «age»
        if (hours >= 26) alerts.fire("backup " + last.path("label").asText() + " đã " + hours + " giờ tuổi"); «age,alert»

        Map<String, Object> a = jdbc.queryForMap( «archiver»
            "SELECT last_archived_time, last_failed_time FROM pg_stat_archiver"); «archiver»
        Timestamp ok = (Timestamp) a.get("last_archived_time"), fail = (Timestamp) a.get("last_failed_time"); «archiver»
        if (ok == null || ok.toInstant().isBefore(Instant.now().minus(Duration.ofMinutes(5)))) «archiver»
            alerts.fire("WAL không được archive trong 5 phút"); «alert»
        if (fail != null && (ok == null || fail.after(ok))) «archiver»
            alerts.fire("archive_command đang lỗi: xem last_failed_wal"); «alert»
    }
}
`,
  },
  csharp: {
    file: 'BackupCheck.cs',
    source: `// BackupCheck.cs: chạy mỗi 15 phút, báo động khi backup hoặc WAL archive quá hạn
public sealed class BackupCheck(NpgsqlDataSource db, IAlerts alerts) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(15));
        do { await CheckAsync(ct); } while (await timer.WaitForNextTickAsync(ct));
    }

    async Task CheckAsync(CancellationToken ct)
    {
        var psi = new ProcessStartInfo("pgbackrest", "--stanza=shop --output=json info") { RedirectStandardOutput = true }; «info»
        using var p = Process.Start(psi)!; «info»
        using var doc = await JsonDocument.ParseAsync(p.StandardOutput.BaseStream, cancellationToken: ct); «info»
        var backups = doc.RootElement[0].GetProperty("backup"); «info»
        if (backups.GetArrayLength() == 0) { await alerts.Fire("không có backup nào trong kho"); return; } «alert»
        var last = backups[backups.GetArrayLength() - 1]; // mới nhất nằm cuối «age»
        var stop = DateTimeOffset.FromUnixTimeSeconds(last.GetProperty("timestamp").GetProperty("stop").GetInt64()); «age»
        var age = DateTimeOffset.UtcNow - stop; «age»
        if (age > TimeSpan.FromHours(26)) await alerts.Fire($"backup {last.GetProperty("label")} đã {age.TotalHours:F1} giờ tuổi"); «age,alert»

        await using var cmd = db.CreateCommand("SELECT last_archived_time, last_failed_time FROM pg_stat_archiver"); «archiver»
        await using var r = await cmd.ExecuteReaderAsync(ct); «archiver»
        await r.ReadAsync(ct); «archiver»
        DateTime? ok = r.IsDBNull(0) ? null : r.GetDateTime(0), fail = r.IsDBNull(1) ? null : r.GetDateTime(1); «archiver»
        if (ok is null || DateTime.UtcNow - ok > TimeSpan.FromMinutes(5)) «archiver»
            await alerts.Fire("WAL không được archive trong 5 phút"); «alert»
        if (fail is not null && (ok is null || fail > ok)) «archiver»
            await alerts.Fire("archive_command đang lỗi: xem last_failed_wal"); «alert»
    }
}
`,
  },
  rust: {
    file: 'backupcheck.rs',
    source: `// backupcheck.rs: gọi mỗi 15 phút (tokio interval), báo động khi backup hoặc WAL archive quá hạn
use chrono::{DateTime, Duration, Utc};
use serde_json::Value;
use sqlx::PgPool;

pub async fn check(db: &PgPool, alert: &impl Fn(String)) -> anyhow::Result<()> {
    let out = tokio::process::Command::new("pgbackrest") «info»
        .args(["--stanza=shop", "--output=json", "info"]).output().await?; «info»
    let info: Value = serde_json::from_slice(&out.stdout)?; «info»
    let Some(last) = info[0]["backup"].as_array().and_then(|b| b.last()) else { «age»
        alert("không có backup nào trong kho".into()); «alert»
        return Ok(());
    };
    let stop = DateTime::from_timestamp(last["timestamp"]["stop"].as_i64().unwrap_or(0), 0).unwrap(); «age»
    if Utc::now() - stop > Duration::hours(26) { «age»
        alert(format!("backup {} đã {} giờ tuổi", last["label"], (Utc::now() - stop).num_hours())); «alert»
    }
    let (ok, fail): (Option<DateTime<Utc>>, Option<DateTime<Utc>>) = sqlx::query_as( «archiver»
        "SELECT last_archived_time, last_failed_time FROM pg_stat_archiver").fetch_one(db).await?; «archiver»
    if ok.map_or(true, |t| Utc::now() - t > Duration::minutes(5)) { «archiver»
        alert("WAL không được archive trong 5 phút".into()); «alert»
    }
    if fail.is_some() && fail > ok { // với Option: None < Some(_) «archiver»
        alert("archive_command đang lỗi: xem last_failed_wal".into()); «alert»
    }
    Ok(())
}
`,
  },
};

/* ---------------- Số liệu ---------------- */

const ORD = 8_412_337;
const fmt = (n: number) => n.toLocaleString('de-DE'); // 8.412.337

/** Giờ → "14:03" (h tính từ 00:00 ngày 29/11). */
function hhmm(h: number) {
  const m = Math.round((h % 24) * 60);
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
const day = (h: number) => (h < 24 ? '29/11' : '30/11');
const dur = (min: number) => (min < 60 ? `${min} phút` : `${Math.floor(min / 60)} giờ ${String(min % 60).padStart(2, '0')}`);

const NAME: Record<Strategy, string> = {
  pitr: 'base backup + WAL archive',
  dump: 'pg_dump hằng đêm',
  replica: 'chỉ có replica',
  delayed: 'delayed replica 1 giờ',
};

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const st: Strategy = (['pitr', 'dump', 'replica', 'delayed'] as const).find((x) => x === inputs.strategy) ?? 'pitr';
  const night = inputs.incident === 'night';
  const late = inputs.detect === 'late';
  const pick = <T,>(o: Record<Strategy, T>): T => o[st];

  // Sự cố
  const T = night ? 25 + 55 / 60 + 7 / 3600 : 38 + 3 / 60 + 12 / 3600;
  const tText = night ? '01:55:07' : '14:03:12';
  const tFull = night ? '2026-11-30 01:55:07.091+07' : '2026-11-30 14:03:12.418+07';
  const xid = night ? '48021954' : '48213377';
  const commitLsn = night ? '59/0E3D1A70' : '6E/5C0F1E28';
  const D = late ? 1.5 : 10 / 60;
  const detText = hhmm(T + D);
  // Backup dùng để khôi phục: bản 02:00 gần nhất TRƯỚC sự cố
  const base = night ? 2 : 26;
  const baseText = night ? '02:00 hôm qua (29/11)' : '02:00 hôm nay';
  const baseLabel = night ? '20261129-020003F' : '20261130-020002F';
  const walGB = night ? 191 : 85;
  const segs = walGB * 64;
  const replayMin = night ? 91 : 40;
  const startLsn = night ? '2B/41000028' : '59/12000028';
  const firstSeg = night ? '000000010000002B00000041' : '000000010000005900000012';
  // Đơn hàng
  const lostDump = night ? 41_236 : 17_612; // đơn tạo sau bản dump/base backup gần nhất
  const perHour = night ? 300 : 2_300;
  const newAfter = Math.round(perHour * D); // đơn mới vào primary sau sự cố, trước khi phát hiện
  const tooLate = st === 'delayed' && D > 1;

  const r = recorder<S>({
    phase: 'Bình thường',
    now: T - 0.5,
    incident: false,
    detect: false,
    target: false,
    applied: st === 'replica' ? T - 0.5 : st === 'delayed' ? T - 1.5 : null,
    walTo: st === 'pitr' ? T - 0.52 : null,
    restored: null,
    backups: st === 'pitr' || st === 'dump' ? (T > 27 ? [2, 26] : [2]) : [],
    p: { title: 'Primary', sub: 'PostgreSQL 17 · 500 GB', big: `orders: ${fmt(ORD)}`, bigTone: 'app', line: 'đang phục vụ ~2.300 đơn/giờ', tone: 'app' },
    m:
      st === 'pitr'
        ? { title: 'Kho backup (S3)', sub: 'pgBackRest · region khác', big: 'base 02:00 · 500 GB', bigTone: 'hw', line: 'WAL: chuỗi segment 16 MB', tone: 'hw' }
        : st === 'dump'
          ? { title: 'Kho backup (S3)', sub: 'pg_dump -Fc mỗi đêm', big: 'dump 02:00 · 90 GB', bigTone: 'hw', line: 'giữ 7 bản gần nhất', tone: 'hw' }
          : null,
    r:
      st === 'pitr'
        ? { title: 'Máy khôi phục', sub: 'chưa tạo', big: '—', bigTone: 'muted', line: '', tone: 'muted', dim: true, dashed: true }
        : st === 'dump'
          ? { title: 'DB phụ shop_side', sub: 'chưa tạo', big: '—', bigTone: 'muted', line: '', tone: 'muted', dim: true, dashed: true }
          : st === 'replica'
            ? { title: 'Replica (AZ khác)', sub: 'hot standby · async', big: `orders: ${fmt(ORD)}`, bigTone: 'app', line: 'replay_lag 0,005 s', tone: 'net' }
            : {
                title: 'Delayed replica',
                sub: 'apply_delay = 1 giờ',
                big: `orders: ${fmt(ORD - perHour)}`,
                bigTone: 'app',
                line: `đang áp dụng WAL lúc ${hhmm(T - 1.5)}`,
                tone: 'dns',
              },
    flow: st === 'pitr' ? ['pm'] : st === 'dump' ? [] : ['pr'],
    pkt: { text: 'WAL', at: st === 'replica' || st === 'delayed' ? 'pr' : 'pm', tone: 'kernel', visible: false },
    term: { title: 'psql', lines: [] },
    rpo: null,
    rto: null,
    phases: [],
  });

  const PH: Record<Strategy, S['phases']> = {
    pitr: [
      { name: 'Dựng máy mới', min: 10, st: 'todo' },
      { name: 'Tải base 500 GB', min: 25, st: 'todo' },
      { name: `Phát lại ${walGB} GB WAL`, min: replayMin, st: 'todo' },
      { name: 'Kiểm tra', min: 10, st: 'todo' },
      { name: 'Chép về primary', min: 15, st: 'todo' },
    ],
    dump: [
      { name: 'Tải file dump 90 GB', min: 6, st: 'todo' },
      { name: 'pg_restore -t orders', min: 20, st: 'todo' },
      { name: 'Kiểm tra', min: 5, st: 'todo' },
      { name: 'Chép về primary', min: 15, st: 'todo' },
    ],
    replica: [
      { name: 'Kiểm tra replica', min: 2, st: 'todo' },
      { name: 'Tìm nguồn khác', min: 0, st: 'todo' },
    ],
    delayed: [
      { name: 'Dừng replay', min: 1, st: 'todo' },
      { name: 'Phát lại tới trước DELETE', min: 5, st: 'todo' },
      { name: 'Kiểm tra', min: 5, st: 'todo' },
      { name: 'Chép về primary', min: 15, st: 'todo' },
    ],
  };
  const rtoMin = PH[st].reduce((a, p) => a + p.min, 0);
  const setPh = (s: S, i: number, v: PhaseSt) => {
    if (s.phases[i]) s.phases[i].st = v;
  };
  const advance = (s: S, min: number) => {
    s.now += min / 60;
  };

  /* ---------- 1. Hệ thống ---------- */
  r.step(
    {
      title: `Shop 500 GB, bảng orders ${fmt(ORD)} đơn`,
      note: (
        <>
          <p>
            Database của shop: PostgreSQL 17, 500 GB, ghi khoảng 10 GB WAL mỗi giờ ban ngày, 3 GB/giờ ban đêm. Bảng <code>orders</code> có{' '}
            {fmt(ORD)} đơn, thêm ~2.300 đơn/giờ lúc cao điểm, ~300 đơn/giờ lúc đêm.
          </p>
          <p>
            Chiến lược bảo vệ dữ liệu đang xét: <b>{NAME[st]}</b>.{' '}
            {pick({
              pitr: 'Mỗi đêm 02:00 chụp base backup lên S3, và mọi segment WAL được đẩy lên S3 liên tục.',
              dump: 'Mỗi đêm 02:00 chạy pg_dump, giữ 7 file gần nhất trên S3. Giữa hai lần dump không lưu gì thêm.',
              replica: 'Một streaming replica ở AZ khác, sẵn sàng failover. Đội nghĩ "đã có replica rồi, cần gì backup".',
              delayed: 'Một replica cố ý trễ 1 giờ: nhận WAL ngay nhưng chỉ áp dụng giao dịch sau khi chúng commit đủ 1 giờ.',
            })}
          </p>
        </>
      ),
      code: pick({ pitr: sh('pgbackrest --stanza=shop --type=full'), dump: sh('pg_dump -Fc'), replica: cf('primary_conninfo'), delayed: cf('primary_conninfo', 'standby.signal') }),
      log: log.app(`strategy=${st} · DB 500 GB · orders=${ORD}`),
    },
    (s) => {
      s.term = {
        title: 'psql',
        lines: [
          { t: "SELECT pg_size_pretty(pg_database_size('shop')), count(*) FROM orders;" },
          { t: ' pg_size_pretty |  count' },
          { t: ` 500 GB         | ${ORD}` },
        ],
      };
    },
  );

  /* ---------- 2. Cơ chế chính ---------- */
  r.step(
    {
      title: pick({
        pitr: '02:00: base backup vật lý, chạy khi DB vẫn phục vụ',
        dump: '02:00: pg_dump, ảnh chụp logical nhất quán',
        replica: 'Streaming replication: replica áp dụng WAL trong vài ms',
        delayed: 'recovery_min_apply_delay = 1h: nhận ngay, áp dụng sau',
      }),
      note: pick({
        pitr: (
          <>
            <p>
              Base backup chép nguyên các file dữ liệu (500 GB) trong lúc DB vẫn ghi, nên bản thân các file <b>không nhất quán</b>: trang
              này chép trước khi sửa, trang kia chép sau. Nó ghi lại LSN bắt đầu (backup_label); khôi phục phải phát lại WAL từ điểm đó tới
              ít nhất điểm kết thúc backup thì mới nhất quán.
            </p>
            <p>
              pgBackRest chép song song 8 tiến trình, nén zstd còn ~150 GB, mã hoá rồi đẩy lên S3 ở region khác, mất khoảng 1 giờ. Mỗi bản
              có nhãn kiểu <code>{baseLabel}</code>.
            </p>
          </>
        ),
        dump: (
          <>
            <p>
              <code>pg_dump</code> đọc dữ liệu qua SQL bên trong một giao dịch REPEATABLE READ: dù chạy từ 02:00 tới 03:40, mọi bảng đều
              được xuất như chúng là lúc <b>02:00:00</b>. File <code>-Fc</code> (custom format) nén còn 90 GB, chỉ chứa dữ liệu và định
              nghĩa, không chứa index đã dựng sẵn.
            </p>
            <p>
              Ưu điểm: khôi phục được từng bảng, sang được phiên bản PostgreSQL khác. Nhược điểm: chỉ có <b>một thời điểm mỗi ngày</b>, và
              khôi phục cả DB phải dựng lại mọi index.
            </p>
          </>
        ),
        replica: (
          <>
            <p>
              Primary gửi WAL qua kết nối replication ngay khi ghi; replica phát lại liên tục. <code>replay_lag</code> thường vài ms. Mục
              đích của nó là <b>sẵn sàng cao</b>: primary chết thì Patroni đưa replica lên trong khoảng 30 giây, và đọc tải được chia bớt.
            </p>
            <p>Nó là bản sao của trạng thái <b>hiện tại</b>, không phải của quá khứ.</p>
          </>
        ),
        delayed: (
          <>
            <p>
              Replica nhận và lưu WAL ngay như replica thường, nhưng trước khi áp dụng một bản ghi COMMIT, nó đợi tới khi thời điểm commit +
              1 giờ. Kết quả: dữ liệu trên nó luôn là trạng thái của <b>1 giờ trước</b>.
            </p>
            <p>
              Đây là "nút hoàn tác" có giới hạn: nếu phát hiện lỗi trong vòng 1 giờ, ta dừng nó lại trước khi lỗi được áp dụng. Đổi lại, nó
              vô dụng cho đọc tải và failover chậm (phải phát lại 1 giờ WAL trước khi lên primary).
            </p>
          </>
        ),
      }),
      code: pick({
        pitr: sh('pgbackrest --stanza=shop --type=full', 'pg_basebackup'),
        dump: sh('pg_dump -Fc'),
        replica: cf('primary_conninfo'),
        delayed: cf('recovery_min_apply_delay'),
      }),
      log: pick({
        pitr: log.os(`pgbackrest backup: new backup label = ${night ? '20261129-020003F' : '20261130-020002F'}`),
        dump: log.os('pg_dump: snapshot 02:00:00, 03:40:12 done (90 GB)'),
        replica: log.net('walsender → replica-a: streaming 6E/5B0000A0, replay_lag 5 ms'),
        delayed: log.net(`replica-delayed: receive ${hhmm(T - 0.5)}, apply ${hhmm(T - 1.5)}`),
      }),
    },
    (s) => {
      if (st === 'pitr' || st === 'dump') s.flow = ['pm'];
      s.pkt = {
        text: pick({ pitr: 'base backup', dump: 'dump 90 GB', replica: 'WAL', delayed: 'WAL' }),
        at: st === 'replica' || st === 'delayed' ? 'pr' : 'pm',
        tone: st === 'replica' || st === 'delayed' ? 'kernel' : 'hw',
        visible: true,
      };
      s.term = pick({
        pitr: {
          title: 'pgbackrest --stanza=shop info',
          lines: [
            { t: 'stanza: shop' },
            { t: '    status: ok' },
            { t: '    cipher: aes-256-cbc' },
            { t: '    wal archive min/max (17): 000000010000002A000000C1/...' },
            { t: '' },
            { t: '    full backup: 20261129-020003F' },
            { t: '        database size: 500GB, database backup size: 500GB' },
            { t: '        repo1: backup size: 151.2GB' },
            ...(T > 27 ? [{ t: '    full backup: 20261130-020002F', tone: 'ok' as Tone }] : []),
          ],
        },
        dump: {
          title: 'cron 02:00',
          lines: [
            { t: 'pg_dump -Fc -f /backup/shop-2026-11-30.dump shop' },
            { t: '  → snapshot REPEATABLE READ lúc 02:00:00' },
            { t: '  → xong 03:40:12, 90 GB' },
            { t: 'aws s3 cp /backup/shop-2026-11-30.dump s3://shop-backup/' },
          ],
        },
        replica: {
          title: 'psql (trên primary)',
          lines: [
            { t: 'SELECT application_name, state, sync_state, replay_lag' },
            { t: '  FROM pg_stat_replication;' },
            { t: ' application_name |   state   | sync_state |   replay_lag' },
            { t: ' replica-a        | streaming | async      | 00:00:00.005', tone: 'ok' },
          ],
        },
        delayed: {
          title: 'psql (trên delayed replica)',
          lines: [
            { t: 'SELECT pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn(),' },
            { t: '       now() - pg_last_xact_replay_timestamp() AS behind;' },
            { t: ' receive_lsn | replay_lsn  |  behind' },
            { t: ' 6E/5B0000A0 | 6D/E1002230 | 01:00:00.4', tone: 'dns' },
          ],
        },
      });
    },
  );

  /* ---------- 3. Giữa hai lần backup ---------- */
  r.step(
    {
      title: pick({
        pitr: 'Giữa hai bản base: WAL được archive liên tục',
        dump: 'Giữa hai lần dump: không lưu gì cả',
        replica: 'Mọi thay đổi tới replica gần như ngay lập tức',
        delayed: 'Cửa sổ 1 giờ: WAL đã nhận nhưng chưa áp dụng',
      }),
      note: pick({
        pitr: (
          <>
            <p>
              WAL được chia thành các <b>segment 16 MB</b>. Mỗi khi một segment đầy, PostgreSQL gọi <code>archive_command</code> để đẩy nó
              lên kho; lệnh trả về 0 thì segment mới được phép tái sử dụng. Ban ngày là ~640 segment mỗi giờ.
            </p>
            <p>
              Lúc ít ghi, một segment có thể mất rất lâu mới đầy. <code>archive_timeout = 60s</code> ép đóng segment sau tối đa 60 giây,
              nên dữ liệu chưa lên kho không bao giờ cũ hơn ~1 phút. Base backup + chuỗi WAL <b>liền mạch</b> = khôi phục được về bất kỳ
              giây nào từ lúc có base backup.
            </p>
          </>
        ),
        dump: (
          <>
            <p>
              Mọi thay đổi sau 02:00 chỉ tồn tại trên primary (và replica nếu có). Bản dump đêm qua không biết gì về chúng. Đây là lý do
              RPO của pg_dump hằng đêm là <b>tới 24 giờ</b>.
            </p>
          </>
        ),
        replica: (
          <>
            <p>
              Replica áp dụng từng giao dịch vài ms sau khi primary commit. Với lỗi phần cứng, đó là điều tuyệt vời. Với lỗi của con người,
              đó là vấn đề: lỗi cũng được chép sang với cùng tốc độ.
            </p>
          </>
        ),
        delayed: (
          <>
            <p>
              Trên delayed replica luôn có ~1 giờ WAL (~10 GB ban ngày) đã nhận nhưng chưa áp dụng (dải nhạt trên dòng thời gian). Nếu một
              lệnh phá hoại xuất hiện trong dải đó, ta còn kịp dừng replica trước khi nó tới.
            </p>
          </>
        ),
      }),
      code: pick({ pitr: cf('archive_mode', 'archive_timeout'), dump: sh('pg_dump -Fc'), replica: cf('primary_conninfo'), delayed: cf('recovery_min_apply_delay') }),
      log: pick({
        pitr: log.os(`archiver: archived ${firstSeg.slice(0, 16)}… (640 segment/giờ)`),
        dump: log.warn('không có gì được lưu sau 02:00'),
        replica: log.net('replay_lag 0,004–0,008 s'),
        delayed: log.net('received-but-not-applied: ~10 GB WAL'),
      }),
    },
    (s) => {
      s.now = T - 0.3;
      if (st === 'pitr') {
        s.walTo = s.now - 0.02;
        s.pkt = { text: 'WAL 16 MB', at: 'pm', tone: 'kernel', visible: true };
        s.term = {
          title: 'psql: SELECT * FROM pg_stat_archiver',
          lines: [
            { t: ' archived_count |    last_archived_wal     | last_archived_time' },
            { t: `         ${night ? '419882' : '427130'} | ${firstSeg.slice(0, 16)}…  | ${hhmm(s.now)}:41`, tone: 'ok' },
            { t: ' failed_count | last_failed_wal | last_failed_time' },
            { t: '            0 |                 |', tone: 'ok' },
          ],
        };
      } else if (st === 'dump') {
        s.flow = [];
        s.pkt.visible = false;
      } else {
        s.applied = st === 'replica' ? s.now : s.now - 1;
      }
    },
  );

  /* ---------- 4. Phần cứng hỏng thì sao ---------- */
  const hwRpo = pick({ pitr: '≤ 1 phút WAL', dump: 'tới 24 giờ', replica: 'vài ms', delayed: 'vài ms' });
  const hwRto = pick({ pitr: '~1–2 giờ', dump: '6–8 giờ', replica: '~30 giây', delayed: '~10 phút' });
  r.step(
    {
      title: 'Nếu ổ đĩa primary hỏng ngay lúc này?',
      note: (
        <>
          <p>
            Hai con số đo mọi chiến lược: <b>RPO</b> (Recovery Point Objective): mất tối đa bao nhiêu dữ liệu, và <b>RTO</b> (Recovery Time
            Objective): mất bao lâu mới chạy lại.
          </p>
          <p>
            {pick({
              pitr: 'Mất phần WAL chưa kịp lên kho: tối đa ~60 giây nhờ archive_timeout. Khôi phục = tải base backup + phát lại WAL, khoảng 1–2 giờ. Thường đi kèm một replica để failover nhanh.',
              dump: 'Mất mọi thứ từ 02:00. Khôi phục cả DB từ dump: nạp 500 GB rồi dựng lại toàn bộ index và chạy ANALYZE, cỡ 6–8 giờ.',
              replica: 'Đây là sân nhà của replica: failover ~30 giây, async thì mất vài ms giao dịch cuối, synchronous thì không mất gì.',
              delayed: 'Delayed replica đã nhận đủ WAL nên gần như không mất gì, nhưng phải phát lại 1 giờ WAL tồn đọng trước khi lên primary: chậm hơn replica thường.',
            })}{' '}
            Nhưng phần cứng hỏng không phải sự cố duy nhất.
          </p>
        </>
      ),
      code: pick({ pitr: cf('archive_timeout'), dump: sh('pg_dump -Fc'), replica: cf('primary_conninfo'), delayed: cf('recovery_min_apply_delay') }),
      log: log.app(`hỏng phần cứng: RPO ${hwRpo}, RTO ${hwRto}`),
    },
    (s) => {
      s.pkt.visible = false;
      s.rpo = { label: 'RPO · hỏng phần cứng', v: hwRpo, tone: st === 'dump' ? 'danger' : 'ok' };
      s.rto = { label: 'RTO · hỏng phần cứng', v: hwRto, tone: st === 'dump' ? 'danger' : 'ok' };
    },
  );

  /* ---------- 5. Sự cố ---------- */
  r.step(
    {
      title: `${tText}: DELETE FROM orders; (thiếu WHERE)`,
      note: (
        <>
          <p>
            Một kỹ sư định xoá đơn test: <code>DELETE FROM orders WHERE status = 'test'</code>. Anh chạy nhầm cửa sổ psql đang nối production,
            dòng WHERE chưa kịp dán. psql ở chế độ autocommit: lệnh chạy 41 giây và commit lúc <b>{tFull}</b>.{' '}
            <code>DELETE {ORD}</code>.
          </p>
          <p>
            Nếu <code>order_items</code>, <code>payments</code> có khoá ngoại <code>ON DELETE CASCADE</code> thì chúng cũng đã bị xoá theo, và
            đều phải khôi phục. Không có lỗi phần cứng nào: database làm đúng điều nó được bảo.
          </p>
        </>
      ),
      code: cf('log_min_duration_statement', 'log_line_prefix'),
      log: log.warn(`${tFull} [48213] dev@shop xid=${xid} LOG: duration: 41207 ms statement: DELETE FROM orders;`),
    },
    (s) => {
      s.phase = 'Sự cố';
      s.now = T;
      s.incident = true;
      if (st === 'pitr') s.walTo = T;
      s.p = { ...s.p, big: 'orders: 0', bigTone: 'danger', line: `DELETE ${ORD}`, lineTone: 'danger', tone: 'danger', active: true };
      s.pkt = { text: 'DELETE', at: st === 'replica' || st === 'delayed' ? 'pr' : 'pm', tone: 'danger', visible: st !== 'dump' };
      s.rpo = null;
      s.rto = null;
      s.term = {
        title: 'psql (production, autocommit)',
        lines: [
          { t: 'shop=> DELETE FROM orders', tone: 'danger' },
          { t: 'shop-> ;', tone: 'danger' },
          { t: `DELETE ${ORD}`, tone: 'danger' },
          { t: 'Time: 41207.331 ms (00:41.207)' },
        ],
      };
    },
  );

  /* ---------- 6. Lan tới đâu ---------- */
  r.step(
    {
      title: pick({
        pitr: 'Lệnh DELETE cũng vào WAL, nhưng quá khứ vẫn còn',
        dump: 'Bản dump 02:00 không bị ảnh hưởng',
        replica: 'Replica áp dụng DELETE sau 3 ms',
        delayed: `Delayed replica nhận DELETE, sẽ áp dụng lúc ${hhmm(T + 1)}`,
      }),
      note: pick({
        pitr: (
          <>
            <p>
              DELETE sinh ~1,5 GB WAL và chúng được archive như mọi thứ khác. Nhưng kho chỉ <b>thêm vào</b>, không sửa gì cũ: base backup{' '}
              {baseText} + WAL tới {tText} vẫn mô tả chính xác database ngay trước lệnh. Chỉ cần phát lại tới đúng chỗ rồi dừng.
            </p>
          </>
        ),
        dump: (
          <>
            <p>
              File dump là ảnh chụp lúc 02:00, nằm yên trên S3. Nó còn nguyên {fmt(ORD - lostDump)} đơn, nhưng không có {fmt(lostDump)} đơn
              tạo sau 02:00 {night ? 'hôm qua' : 'hôm nay'}.
              {night ? ' Tệ hơn: job dump đêm nay chạy lúc 02:00, 5 phút SAU sự cố, nên bản mới nhất chứa một bảng orders rỗng.' : ''}
            </p>
          </>
        ),
        replica: (
          <>
            <p>
              Đúng như thiết kế: replica nhận WAL của DELETE và áp dụng ngay. Trên replica, <code>orders</code> cũng có 0 dòng. Replication
              chép <b>mọi</b> thay đổi hợp lệ, và với database, DELETE thiếu WHERE là thay đổi hợp lệ.
            </p>
          </>
        ),
        delayed: (
          <>
            <p>
              Delayed replica nhận WAL của DELETE ngay (vào <code>pg_wal</code> của nó), nhưng chỉ áp dụng commit khi đủ 1 giờ: lúc{' '}
              <b>{hhmm(T + 1)}</b>. Trên nó, bảng orders vẫn đầy đủ (trạng thái của {hhmm(T - 1)}). Đồng hồ bắt đầu đếm ngược.
            </p>
          </>
        ),
      }),
      code: pick({ pitr: cf('archive_command'), dump: sh('pg_dump -Fc'), replica: cf('primary_conninfo'), delayed: cf('recovery_min_apply_delay') }),
      log: pick({
        pitr: log.os(`archiver: segment chứa commit ${commitLsn} → S3`),
        dump: log.ok('s3://shop-backup/shop-*.dump: không đổi'),
        replica: log.warn('replica-a: replay DELETE (xid ' + xid + ') +3 ms → orders = 0'),
        delayed: log.net(`replica-delayed: received ${commitLsn}, apply at ${hhmm(T + 1)}`),
      }),
    },
    (s) => {
      if (st === 'replica') {
        s.applied = T;
        s.r = { ...s.r, big: 'orders: 0', bigTone: 'danger', line: 'đã áp dụng DELETE', lineTone: 'danger', tone: 'danger' };
      }
      if (st === 'delayed') {
        s.applied = T - 1;
        s.r = { ...s.r, line: `đang áp dụng WAL lúc ${hhmm(T - 1)}` };
      }
      if (st === 'dump' && night) s.backups = [2, 26];
      s.pkt.visible = false;
      s.p = { ...s.p, active: false };
    },
  );

  /* ---------- 7. Phát hiện ---------- */
  r.step(
    {
      title: `${detText}: phát hiện sau ${late ? '90' : '10'} phút`,
      note: (
        <>
          <p>
            {late
              ? 'Không có cảnh báo nào bắt được: CPU, latency, lỗi 5xx đều bình thường. 90 phút sau, bộ phận CSKH dồn ticket "đơn của tôi biến mất" mới tới tay kỹ sư trực.'
              : 'Dashboard "số đơn trong DB" rơi về 0 và cảnh báo bắn sau vài phút; kỹ sư gây ra lỗi cũng tự nhận ra. 10 phút sau, sự cố được tuyên bố.'}
          </p>
          <p>
            Trong lúc đó app vẫn chạy: {fmt(newAfter)} đơn <b>mới</b> đã vào bảng orders trên primary. Chúng là dữ liệu thật, không được làm
            mất khi khôi phục.
            {tooLate ? (
              <>
                {' '}
                Và delayed replica đã áp dụng DELETE từ {hhmm(T + 1)}: trễ 1 giờ không đủ cho 90 phút phát hiện.
              </>
            ) : null}
          </p>
        </>
      ),
      code: cf('log_min_duration_statement'),
      log: late ? log.warn(`${detText} CSKH: 37 ticket "không thấy đơn hàng"`) : log.warn(`${detText} ALERT orders_rows_total dropped 100% in 5m`),
    },
    (s) => {
      s.phase = 'Ứng phó';
      s.now = T + D;
      s.detect = true;
      if (st === 'pitr') s.walTo = T + D;
      if (st === 'replica') s.applied = T + D;
      if (st === 'delayed') {
        s.applied = T + D - 1;
        if (tooLate) s.r = { ...s.r, big: 'orders: 0', bigTone: 'danger', line: `đã áp dụng DELETE lúc ${hhmm(T + 1)}`, lineTone: 'danger', tone: 'danger' };
        else s.r = { ...s.r, line: `đang áp dụng WAL lúc ${hhmm(T + D - 1)}` };
      }
      s.p = { ...s.p, big: `orders: ${fmt(newAfter)}`, line: `${fmt(newAfter)} đơn mới sau sự cố`, lineTone: 'app' };
      s.phases = PH[st].map((p) => ({ ...p }));
      s.term = {
        title: 'psql',
        lines: [
          { t: 'SELECT count(*), min(created_at) FROM orders;' },
          { t: `  count |       min` },
          { t: ` ${String(newAfter).padStart(6)} | 2026-11-30 ${tText.slice(0, 5)}:4x+07`, tone: 'danger' },
        ],
      };
    },
  );

  /* ---------- 8. Cầm máu ---------- */
  r.step(
    {
      title: pick({
        pitr: 'Đừng vội: không đụng primary, đẩy WAL lên kho',
        dump: night ? 'Giữ lại bản dump tốt trước khi job xoay vòng xoá mất' : 'Đừng vội: giữ nguyên primary, khoá bản dump',
        replica: 'Kiểm tra replica trước khi nghĩ tới failover',
        delayed: tooLate ? 'Dừng delayed replica: đã quá muộn' : 'Việc đầu tiên: dừng delayed replica NGAY',
      }),
      note: pick({
        pitr: (
          <>
            <p>
              Sai lầm kinh điển lúc hoảng: restore đè lên primary. Làm vậy mất luôn {fmt(newAfter)} đơn mới và mọi thay đổi khác ở các bảng
              không liên quan. Đúng là: primary để nguyên, khôi phục ra <b>máy mới</b>, rồi chép đúng phần bị mất về.
            </p>
            <p>
              Recovery chỉ dừng được khi nó <b>đọc tới</b> bản ghi commit của DELETE. Segment chứa bản ghi đó phải có trên kho:{' '}
              <code>SELECT pg_switch_wal()</code> ép đóng và archive ngay thay vì đợi. Thiếu nó, PostgreSQL 13+ báo FATAL "recovery ended
              before configured recovery target was reached".
            </p>
          </>
        ),
        dump: (
          <>
            <p>
              Không restore đè lên primary: mất {fmt(newAfter)} đơn mới và mọi thay đổi ở bảng khác từ 02:00.{' '}
              {night
                ? 'Quan trọng hơn: job xoay vòng giữ 7 bản, và bản mới nhất (02:00 hôm nay) đã chứa bảng orders rỗng. Tắt xoay vòng, đánh dấu bản 29/11 là bản cần dùng.'
                : 'Tắt job xoay vòng để không bản dump nào bị xoá trong lúc xử lý.'}
            </p>
          </>
        ),
        replica: (
          <>
            <p>
              Phản xạ đầu tiên của nhiều đội: "failover sang replica". Trước khi làm, hỏi replica đang có gì. Failover sang một bản sao cũng
              trống không giải quyết gì, chỉ tạo thêm một sự cố.
            </p>
          </>
        ),
        delayed: tooLate ? (
          <>
            <p>
              <code>pg_wal_replay_pause()</code> vẫn chạy được, nhưng replica đã áp dụng DELETE từ {hhmm(T + 1)}, 30 phút trước. Không có lệnh
              nào "phát lại ngược": WAL chỉ đi tới.
            </p>
          </>
        ) : (
          <>
            <p>
              Còn {Math.round((1 - D) * 60)} phút trước khi replica tự áp dụng DELETE. Lệnh đầu tiên phải là{' '}
              <code>SELECT pg_wal_replay_pause();</code> trên delayed replica: nó vẫn nhận WAL nhưng dừng áp dụng. Mọi phân tích để sau.
            </p>
            <p>Đây là lý do runbook phải ghi sẵn lệnh này, và người trực phải có quyền chạy nó.</p>
          </>
        ),
      }),
      code: pick({
        pitr: sh('pg_switch_wal'),
        dump: sh('pg_restore -d shop_side'),
        replica: cf('primary_conninfo'),
        delayed: sh('pg_wal_replay_pause'),
      }),
      log: pick({
        pitr: log.ok(`pg_switch_wal → ${commitLsn.split('/')[0]}/5D000000, archived`),
        dump: log.ok(night ? 'retention: tạm dừng; giữ shop-2026-11-29.dump' : 'retention: tạm dừng'),
        replica: log.app('chưa failover: kiểm tra replica trước'),
        delayed: tooLate ? log.warn('pg_wal_replay_pause(): replay đã qua DELETE') : log.ok(`pg_wal_replay_pause() lúc ${detText}: replay dừng ở ${hhmm(T + D - 1)}`),
      }),
    },
    (s) => {
      if (st === 'delayed') {
        setPh(s, 0, tooLate ? 'fail' : 'done');
        s.r = { ...s.r, line: tooLate ? 'đã áp dụng DELETE, đã dừng' : `DỪNG ở ${hhmm(T + D - 1)}`, lineTone: tooLate ? 'danger' : 'ok' };
      }
      if (st === 'pitr') {
        s.pkt = { text: 'WAL', at: 'pm', tone: 'kernel', visible: true };
      }
      s.term = pick({
        pitr: {
          title: 'psql (primary)',
          lines: [
            { t: 'SELECT pg_switch_wal();' },
            { t: ` ${commitLsn.split('/')[0]}/5C2F1000` },
            { t: 'SELECT last_archived_wal FROM pg_stat_archiver;' },
            { t: ` 00000001000000${commitLsn.split('/')[0]}0000005C   ← có commit của DELETE`, tone: 'ok' },
          ],
        },
        dump: {
          title: 'aws s3 ls s3://shop-backup/',
          lines: [
            { t: '2026-11-25 03:38  96.1 GB shop-2026-11-25.dump' },
            { t: '...' },
            { t: '2026-11-29 03:39  90.3 GB shop-2026-11-29.dump', tone: night ? 'ok' : undefined },
            ...(T > 26.1
              ? [{ t: `2026-11-30 03:40  ${night ? '89.8' : '90.4'} GB shop-2026-11-30.dump${night ? '  ← orders rỗng!' : ''}`, tone: (night ? 'danger' : 'ok') as Tone }]
              : []),
          ],
        },
        replica: {
          title: 'psql (replica-a)',
          lines: [{ t: 'SELECT pg_is_in_recovery();' }, { t: ' t' }],
        },
        delayed: {
          title: 'psql (replica-delayed)',
          lines: [
            { t: 'SELECT pg_wal_replay_pause();' },
            { t: 'SELECT pg_get_wal_replay_pause_state(), pg_last_xact_replay_timestamp();' },
            { t: ` paused | 2026-11-${T + D - 1 < 24 ? '29' : '30'} ${hhmm(T + D - 1)}:02+07`, tone: tooLate ? 'danger' : 'ok' },
          ],
        },
      });
    },
  );

  /* ---------- 9. Xác định đúng giao dịch ---------- */
  r.step(
    {
      title: `Tìm chính xác: xid ${xid}, commit ${tText}`,
      note: (
        <>
          <p>
            Khôi phục "về khoảng 14 giờ" là không đủ: dừng sớm vài phút thì mất các đơn hợp lệ trong mấy phút đó, dừng muộn thì DELETE đã
            chạy. Log có <code>log_min_duration_statement = 1s</code> và <code>%x</code> trong <code>log_line_prefix</code> nên dòng log của
            lệnh DELETE (41 giây) có cả giờ lẫn <b>xid {xid}</b>. <code>pg_waldump</code> xác nhận bản ghi COMMIT của xid đó và LSN của nó.
          </p>
          <p>
            Dừng theo <code>recovery_target_xid</code> + <code>recovery_target_inclusive = off</code> là chính xác nhất: dừng ngay trước commit
            của đúng giao dịch đó, giữ mọi giao dịch khác commit trước nó. Dừng theo giờ (<code>recovery_target_time</code>) thì phải chọn
            một mốc trước 14:03:12.418 và chấp nhận mất các giao dịch commit trong khoảng lẻ đó.
          </p>
        </>
      ),
      code: sh('grep', 'pg_waldump'),
      log: log.os(`pg_waldump: rmgr: Transaction … tx: ${xid}, lsn: ${commitLsn}, desc: COMMIT ${tFull.slice(0, 19)}`),
    },
    (s) => {
      s.target = st === 'pitr' || (st === 'delayed' && !tooLate);
      s.term = {
        title: 'shell',
        lines: [
          { t: "grep 'statement: DELETE FROM orders' postgresql-2026-11-30.log" },
          { t: `${tFull.slice(0, 23)} +07 [48213] dev@shop xid=${xid} LOG:`, tone: 'danger' },
          { t: '    duration: 41207.331 ms  statement: DELETE FROM orders;', tone: 'danger' },
          { t: '' },
          { t: `pg_waldump … | grep 'tx: ${xid}' | grep COMMIT` },
          { t: `rmgr: Transaction len (rec/tot): 34/34, tx: ${xid},` },
          { t: `  lsn: ${commitLsn}, desc: COMMIT ${tFull.slice(0, 23)} +07`, tone: 'ok' },
        ],
      };
    },
  );

  /* ---------- Nhánh theo chiến lược ---------- */
  if (st === 'pitr') {
    r.step(
      {
        title: 'Dựng máy mới, tải base backup về',
        note: (
          <>
            <p>
              Máy mới cùng phiên bản PostgreSQL 17, đĩa ≥ 500 GB. <code>pgbackrest restore</code> chọn bản base mới nhất <b>trước</b> mục
              tiêu khôi phục: <code>{baseLabel}</code> ({baseText}). 8 tiến trình tải song song từ S3, giải nén và giải mã: khoảng 25 phút
              cho 500 GB (~350 MB/s).
            </p>
            <p>
              {night
                ? 'Bản base 02:00 hôm nay chụp SAU sự cố nên không dùng được; phải lùi về bản hôm qua và phát lại gần 24 giờ WAL. Đó là lý do phải giữ ít nhất 2 bản base: nếu retention chỉ giữ 1 bản, bản hôm qua và WAL của nó đã bị xoá.'
                : 'pgBackRest cũng tự ghi restore_command và mục tiêu khôi phục vào postgresql.auto.conf, và tạo file recovery.signal.'}
            </p>
          </>
        ),
        code: sh('pgbackrest --stanza=shop --pg1-path', '--type=xid'),
        log: log.os(`pgbackrest restore: repo1: restore backup set ${baseLabel}, size 500GB`),
      },
      (s) => {
        s.phase = 'Khôi phục';
        advance(s, 35);
        if (st === 'pitr') s.walTo = s.now;
        setPh(s, 0, 'done');
        setPh(s, 1, 'done');
        s.flow = ['pm', 'mr'];
        s.pkt = { text: 'base 500 GB', at: 'mr', tone: 'hw', visible: true };
        s.r = { title: 'Máy khôi phục', sub: 'PG 17 · cổng 5433', big: 'base đã tải xong', bigTone: 'hw', line: `backup ${baseLabel}`, tone: 'hw', active: true };
        s.term = {
          title: 'pgbackrest restore',
          lines: [
            { t: 'P00   INFO: restore command begin 2.54.0: --pg1-path=/srv/pg-restore' },
            { t: `             --process-max=8 --stanza=shop --target=${xid}` },
            { t: '             --target-action=pause --target-exclusive --type=xid' },
            { t: `P00   INFO: repo1: restore backup set ${baseLabel}, recovery will start at` },
            { t: `             ${night ? '2026-11-29' : '2026-11-30'} 02:00:03` },
            { t: 'P00   INFO: write updated /srv/pg-restore/postgresql.auto.conf' },
            { t: 'P00   INFO: restore size = 500GB, file total = 61204' },
            { t: 'P00   INFO: restore command end: completed successfully (1489211ms)', tone: 'ok' },
          ],
        };
      },
    );
    r.step(
      {
        title: `Mục tiêu: dừng TRƯỚC giao dịch ${xid}`,
        note: (
          <>
            <p>
              Bốn dòng cấu hình quyết định tất cả: <code>restore_command</code> (lấy segment WAL từ kho), <code>recovery_target_xid</code>,{' '}
              <code>recovery_target_inclusive = off</code> (dừng trước, không phải sau giao dịch đó) và{' '}
              <code>recovery_target_action = 'pause'</code>: tới đích thì dừng ở chế độ chỉ đọc để người kiểm tra, thay vì tự lên primary.
            </p>
            <p>
              Khởi động với <code>archive_mode=off</code>: máy khôi phục không được đẩy WAL của nó vào chính kho của production. Từ PostgreSQL
              12 không còn recovery.conf; mọi thứ nằm trong postgresql.conf + file <code>recovery.signal</code>.
            </p>
          </>
        ),
        code: cf('restore_command', 'recovery.signal'),
        log: log.os(`LOG: starting point-in-time recovery to XID ${xid}`),
      },
      (s) => {
        s.term = {
          title: 'cat /srv/pg-restore/postgresql.auto.conf',
          lines: [
            { t: `restore_command = 'pgbackrest --stanza=shop archive-get %f "%p"'` },
            { t: `recovery_target_xid = '${xid}'`, tone: 'ok' },
            { t: "recovery_target_inclusive = 'false'", tone: 'ok' },
            { t: "recovery_target_action = 'pause'", tone: 'ok' },
            { t: '' },
            { t: 'ls /srv/pg-restore/recovery.signal' },
            { t: 'pg_ctl -D /srv/pg-restore -o "-p 5433 -c archive_mode=off" start' },
          ],
        };
      },
    );
    r.step(
      {
        title: `Phát lại ${walGB} GB WAL (${fmt(segs)} segment)`,
        note: (
          <>
            <p>
              PostgreSQL đọc backup_label, bắt đầu redo từ LSN <code>{startLsn}</code>, rồi gọi <code>restore_command</code> lấy từng segment
              16 MB từ S3 theo đúng thứ tự. Thiếu <b>một</b> segment ở giữa là chuỗi đứt: recovery dừng ở đó, mọi thứ sau đó mất.
            </p>
            <p>
              Redo chạy trên <b>một tiến trình</b> (startup process), thường 30–100 MB/s tuỳ đĩa và kiểu ghi. {walGB} GB ở ~35 MB/s ≈{' '}
              <b>{replayMin} phút</b>. Đây thường là phần dài nhất và khó rút ngắn nhất của RTO; muốn nhanh hơn phải chụp base backup dày hơn
              (hoặc incremental, có sẵn từ PostgreSQL 17 và pgBackRest).
            </p>
          </>
        ),
        code: cf('restore_command'),
        log: [log.os(`LOG: restored log file "${firstSeg}" from archive`), log.os(`LOG: redo starts at ${startLsn}`), log.ok('LOG: consistent recovery state reached')],
      },
      (s) => {
        setPh(s, 2, 'done');
        advance(s, replayMin);
        s.walTo = s.now;
        s.restored = { from: base, to: T - 0.02 };
        s.pkt = { text: `${fmt(segs)} WAL`, at: 'mr', tone: 'kernel', visible: true };
        s.r = { ...s.r, big: 'đang redo…', bigTone: 'kernel', line: `phát lại tới ${hhmm(T - 0.03)}`, tone: 'kernel' };
        s.term = {
          title: 'log của máy khôi phục',
          lines: [
            { t: `LOG:  starting point-in-time recovery to XID ${xid}` },
            { t: `LOG:  restored log file "${firstSeg}" from archive` },
            { t: `LOG:  redo starts at ${startLsn}` },
            { t: 'LOG:  consistent recovery state reached at …', tone: 'ok' },
            { t: 'LOG:  database system is ready to accept read-only connections', tone: 'ok' },
            { t: `LOG:  restored log file "…" from archive   (× ${fmt(segs)})` },
          ],
        };
      },
    );
    r.step(
      {
        title: 'Dừng đúng trước DELETE',
        note: (
          <>
            <p>
              Gặp bản ghi COMMIT của xid {xid}, PostgreSQL dừng <b>trước</b> nó và tạm dừng (pause). Trên máy khôi phục, giao dịch DELETE chưa
              từng commit: bảng orders có đủ {fmt(ORD)} đơn, kể cả đơn tạo lúc {hhmm(T - 0.01)}.
            </p>
            <p>
              Máy đang ở chế độ chỉ đọc, chưa promote. Chưa promote thì vẫn còn đường lùi: nếu thấy chọn sai mục tiêu, sửa cấu hình và
              khởi động lại để phát lại tiếp. Promote rồi là tạo timeline mới, không quay lại được.
            </p>
          </>
        ),
        code: cf('recovery_target_xid', 'recovery_target_action'),
        log: [log.ok(`LOG: recovery stopping before commit of transaction ${xid}, time ${tFull}`), log.os('LOG: pausing at the end of recovery')],
      },
      (s) => {
        s.restored = { from: base, to: T };
        s.r = { ...s.r, big: `orders: ${fmt(ORD)}`, bigTone: 'ok', line: 'pause · chỉ đọc', lineTone: 'ok', tone: 'ok' };
        s.pkt.visible = false;
        s.term = {
          title: 'log của máy khôi phục',
          lines: [
            { t: `LOG:  recovery stopping before commit of transaction ${xid},`, tone: 'ok' },
            { t: `      time ${tFull}`, tone: 'ok' },
            { t: 'LOG:  pausing at the end of recovery' },
            { t: 'HINT:  Execute pg_wal_replay_resume() to promote.' },
          ],
        };
      },
    );
    r.step(
      {
        title: 'Kiểm tra trước khi tin',
        note: (
          <>
            <p>
              Đừng chép về chỉ vì "nó chạy xong". Kiểm tra: số dòng, <code>max(created_at)</code> phải sát {tText}, các bảng con bị CASCADE
              (order_items, payments) cũng đủ, và đối chiếu vài đơn ngẫu nhiên với dữ liệu bên ngoài (cổng thanh toán).
            </p>
            <p>Chỉ cần 10 phút, và nó bắt được lỗi chọn nhầm mục tiêu trước khi lỗi đó được chép vào production.</p>
          </>
        ),
        code: sh('SELECT count(*), max(created_at)'),
        log: log.ok(`orders: ${ORD} rows, max(created_at) = ${tText.slice(0, 5)}:09`),
      },
      (s) => {
        advance(s, 10);
        setPh(s, 3, 'done');
        s.term = {
          title: 'psql -p 5433 (máy khôi phục)',
          lines: [
            { t: 'SELECT count(*), max(created_at) FROM orders;' },
            { t: '  count  |            max' },
            { t: ` ${ORD} | 2026-11-30 ${hhmm(T - 0.001)}:09.77+07`, tone: 'ok' },
            { t: 'SELECT count(*) FROM order_items;' },
            { t: ' 21734902', tone: 'ok' },
          ],
        };
      },
    );
    r.step(
      {
        title: 'Chép phần bị xoá về primary, giữ đơn mới',
        note: (
          <>
            <p>
              Xuất bảng orders từ máy khôi phục, nạp vào bảng tạm trên primary, rồi <code>INSERT … ON CONFLICT (id) DO NOTHING</code>.{' '}
              {fmt(newAfter)} đơn tạo sau sự cố vẫn còn nguyên vì id của chúng không trùng. Làm tương tự cho các bảng bị CASCADE.
            </p>
            <p>
              Cách thay thế: promote máy khôi phục và chuyển app sang đó. Nhanh hơn một chút nhưng mất {fmt(newAfter)} đơn mới và mọi thay đổi
              ở bảng khác kể từ {tText}: chỉ chọn khi primary hỏng thật sự.
            </p>
          </>
        ),
        code: sh('\\copy orders TO', 'INSERT INTO orders SELECT'),
        log: log.ok(`INSERT 0 ${ORD}`),
      },
      (s) => {
        advance(s, 15);
        setPh(s, 4, 'done');
        s.flow = ['rp'];
        s.pkt = { text: `${fmt(ORD)} dòng`, at: 'rp', tone: 'ok', visible: true };
        s.p = { ...s.p, big: `orders: ${fmt(ORD + newAfter)}`, bigTone: 'ok', line: 'đã khôi phục + đơn mới', lineTone: 'ok', tone: 'ok' };
        s.term = {
          title: 'psql -h primary',
          lines: [
            { t: "\\copy orders_restored FROM '/tmp/orders.csv' CSV" },
            { t: `COPY ${ORD}` },
            { t: 'INSERT INTO orders SELECT * FROM orders_restored' },
            { t: '  ON CONFLICT (id) DO NOTHING;' },
            { t: `INSERT 0 ${ORD}`, tone: 'ok' },
            { t: `SELECT count(*) FROM orders;   -- ${ORD + newAfter}`, tone: 'ok' },
          ],
        };
      },
    );
    r.step(
      {
        title: `Kết quả: mất 0 đơn, khôi phục trong ${dur(rtoMin)}`,
        note: (
          <>
            <p>
              <b>RPO = 0</b>: không mất đơn nào. <b>RTO ≈ {dur(rtoMin)}</b> tính từ lúc phát hiện, trong đó phát lại WAL chiếm {replayMin}{' '}
              phút. {night ? 'Sự cố ngay trước giờ backup là trường hợp xấu nhất: phải phát lại gần 24 giờ WAL.' : 'Thử đổi thời điểm sự cố sang 01:55 để thấy RTO tăng khi base backup cũ hơn.'}
            </p>
          </>
        ),
        code: sh('INSERT INTO orders SELECT'),
        log: log.ok(`RPO 0 đơn · RTO ${dur(rtoMin)}`),
      },
      (s) => {
        s.phase = 'Đã khôi phục';
        s.pkt.visible = false;
        s.flow = [];
        s.rpo = { label: 'RPO · lỗi DELETE', v: '0 đơn', tone: 'ok' };
        s.rto = { label: 'RTO · từ lúc phát hiện', v: dur(rtoMin), tone: rtoMin > 120 ? 'danger' : 'ok' };
      },
    );
  } else if (st === 'dump') {
    r.step(
      {
        title: 'Khôi phục cả DB hay chỉ bảng orders?',
        note: (
          <>
            <p>
              Restore toàn bộ 500 GB từ dump: nạp dữ liệu ~2 giờ, dựng lại toàn bộ index ~4 giờ, ANALYZE, tổng 6–8 giờ, và mọi thay đổi ở{' '}
              <i>mọi bảng</i> từ 02:00 cũng mất. Primary vẫn sống, chỉ orders bị xoá: chỉ khôi phục đúng bảng đó vào một DB phụ.
            </p>
            <p>
              <code>pg_restore -t orders</code> lấy được một bảng từ file custom format. Đây là ưu điểm thật của dump logical: bản base
              backup vật lý không lấy riêng một bảng được.
            </p>
          </>
        ),
        code: sh('pg_restore -d shop_side'),
        log: log.app('quyết định: restore riêng bảng orders vào shop_side'),
      },
      (s) => {
        s.phase = 'Khôi phục';
        s.r = { title: 'DB phụ shop_side', sub: 'máy tạm · PG 17', big: 'chờ dữ liệu', bigTone: 'muted', line: '', tone: 'hw', active: true };
      },
    );
    r.step(
      {
        title: 'Tải dump, pg_restore -t orders',
        note: (
          <>
            <p>
              Tải {night ? 'shop-2026-11-29.dump (bản hôm qua, vì bản hôm nay đã chứa orders rỗng)' : 'shop-2026-11-30.dump'} (90 GB, ~6 phút),
              rồi <code>pg_restore -t orders</code>: đọc tuần tự qua file để tìm phần dữ liệu của orders, nạp bằng COPY. ~20 phút.
            </p>
          </>
        ),
        code: sh('pg_restore -d shop_side'),
        log: log.os(`pg_restore: processing data for table "public.orders" (${fmt(ORD - lostDump)} rows)`),
      },
      (s) => {
        advance(s, 26);
        setPh(s, 0, 'done');
        setPh(s, 1, 'done');
        s.flow = ['mr'];
        s.pkt = { text: 'dump 90 GB', at: 'mr', tone: 'hw', visible: true };
        s.r = { ...s.r, big: `orders: ${fmt(ORD - lostDump)}`, bigTone: 'hw', line: 'trạng thái lúc 02:00:00' };
        s.term = {
          title: 'shell',
          lines: [
            { t: `aws s3 cp s3://shop-backup/shop-2026-11-${night ? '29' : '30'}.dump /restore/` },
            { t: `pg_restore -d shop_side -t orders /restore/shop-2026-11-${night ? '29' : '30'}.dump` },
            { t: 'psql -d shop_side -c "SELECT count(*), max(created_at) FROM orders"' },
            { t: '  count  |          max' },
            { t: ` ${ORD - lostDump} | 2026-11-${night ? '29' : '30'} 01:59:58+07`, tone: 'danger' },
          ],
        };
      },
    );
    r.step(
      {
        title: `Dump dừng ở 02:00: thiếu ${fmt(lostDump)} đơn`,
        note: (
          <>
            <p>
              <code>max(created_at)</code> = 01:59:58 {night ? 'hôm qua' : ''}: snapshot của pg_dump. {fmt(lostDump)} đơn tạo từ 02:00 tới{' '}
              {tText} <b>không tồn tại ở đâu cả</b> trong hệ thống backup: primary đã xoá chúng, dump chưa có chúng.
            </p>
            <p>
              Muốn tìm lại phải ghép từ nguồn bên ngoài (đối soát cổng thanh toán, email xác nhận, log ứng dụng): nhiều ngày công và không bao
              giờ đủ.
            </p>
          </>
        ),
        code: sh('pg_dump -Fc'),
        log: log.warn(`thiếu ${lostDump} đơn (02:00 → ${tText})`),
      },
      (s) => {
        advance(s, 5);
        setPh(s, 2, 'done');
        s.pkt.visible = false;
      },
    );
    r.step(
      {
        title: 'Chép về primary',
        note: (
          <>
            <p>
              Như với PITR: nạp vào bảng tạm trên primary, <code>INSERT … ON CONFLICT DO NOTHING</code>, giữ {fmt(newAfter)} đơn mới. Primary
              giờ có {fmt(ORD - lostDump + newAfter)} đơn: thiếu đúng phần dump không có.
            </p>
          </>
        ),
        code: sh('\\copy orders_restored FROM', 'INSERT INTO orders SELECT'),
        log: log.ok(`INSERT 0 ${ORD - lostDump}`),
      },
      (s) => {
        advance(s, 15);
        setPh(s, 3, 'done');
        s.flow = ['rp'];
        s.pkt = { text: `${fmt(ORD - lostDump)} dòng`, at: 'rp', tone: 'ok', visible: true };
        s.p = { ...s.p, big: `orders: ${fmt(ORD - lostDump + newAfter)}`, bigTone: 'danger', line: `thiếu ${fmt(lostDump)} đơn`, lineTone: 'danger', tone: 'danger' };
      },
    );
    r.step(
      {
        title: `Kết quả: mất ${fmt(lostDump)} đơn`,
        note: (
          <>
            <p>
              <b>RPO = {fmt(lostDump)} đơn</b> ({night ? 'gần 24 giờ' : '12 giờ'} dữ liệu). <b>RTO ≈ {dur(rtoMin)}</b>, nhanh chỉ vì primary
              còn sống và ta chỉ cần một bảng. pg_dump vẫn hữu ích (lấy một bảng, chuyển phiên bản, lưu trữ dài hạn), nhưng không thay được
              PITR.
            </p>
          </>
        ),
        code: sh('pg_dump -Fc'),
        log: log.warn(`RPO ${lostDump} đơn · RTO ${dur(rtoMin)}`),
      },
      (s) => {
        s.phase = 'Khôi phục một phần';
        s.pkt.visible = false;
        s.flow = [];
        s.rpo = { label: 'RPO · lỗi DELETE', v: `${fmt(lostDump)} đơn`, tone: 'danger' };
        s.rto = { label: 'RTO · từ lúc phát hiện', v: dur(rtoMin), tone: 'ok' };
      },
    );
  } else if (st === 'replica') {
    r.step(
      {
        title: 'Replica cũng trống',
        note: (
          <>
            <p>
              <code>pg_last_xact_replay_timestamp()</code> trên replica là vài giây trước: nó đã áp dụng DELETE từ {tText}, 3 ms sau primary.
              Bảng orders trên replica: {fmt(newAfter)} dòng, y hệt primary.
            </p>
          </>
        ),
        code: cf('primary_conninfo'),
        log: log.warn(`replica-a: orders = ${newAfter}`),
      },
      (s) => {
        s.phase = 'Khôi phục';
        advance(s, 2);
        setPh(s, 0, 'fail');
        s.r = { ...s.r, big: `orders: ${fmt(newAfter)}`, line: 'giống hệt primary', active: true };
        s.term = {
          title: 'psql (replica-a)',
          lines: [
            { t: 'SELECT count(*) FROM orders;' },
            { t: ` ${newAfter}`, tone: 'danger' },
            { t: 'SELECT pg_last_xact_replay_timestamp();' },
            { t: ` 2026-11-30 ${hhmm(s.now)}:05.31+07` },
          ],
        };
      },
    );
    r.step(
      {
        title: 'Replica là sẵn sàng cao, không phải backup',
        note: (
          <>
            <p>
              Async hay synchronous không đổi được gì: synchronous chỉ bảo đảm replica có <b>chắc chắn</b> mọi giao dịch đã commit, kể cả
              DELETE. Replica bảo vệ khỏi máy chết; nó không bảo vệ khỏi người, bug, migration sai hay ransomware, vì mọi thứ đó đều là thay
              đổi hợp lệ được chép đi trung thành.
            </p>
            <p>Backup phải có khả năng trả lời câu hỏi "dữ liệu lúc X giờ trông thế nào", và replica chỉ biết "bây giờ".</p>
          </>
        ),
        code: cf('primary_conninfo'),
        log: log.warn('failover → vô ích: replica-a có cùng dữ liệu'),
      },
      (s) => {
        s.pkt = { text: 'DELETE', at: 'pr', tone: 'danger', visible: true };
      },
    );
    r.step(
      {
        title: 'Còn nguồn nào để ghép lại?',
        note: (
          <>
            <p>
              Cổng thanh toán có giao dịch đã trả tiền; Kafka topic <code>order-events</code> giữ 7 ngày; email xác nhận; log ứng dụng. Ghép
              lại được phần lớn đơn 7 ngày gần nhất sau vài ngày công, phần cũ hơn (trạng thái giao hàng, đơn tiền mặt) thì gần như mất.
            </p>
          </>
        ),
        code: cf('primary_conninfo'),
        log: log.warn('reconstruct: payments 7 ngày, kafka retention 7d'),
      },
      (s) => {
        s.pkt.visible = false;
        setPh(s, 1, 'fail');
      },
    );
    r.step(
      {
        title: `Kết quả: mất ${fmt(ORD)} đơn`,
        note: (
          <>
            <p>
              <b>RPO = toàn bộ bảng</b>. <b>RTO: không xác định</b> (nhiều ngày ghép tay, không bao giờ đủ). Đây là kịch bản có thật ở nhiều
              công ty có replica, có RAID, có snapshot cùng tài khoản, nhưng chưa có backup có thể khôi phục về thời điểm cũ.
            </p>
          </>
        ),
        code: cf('primary_conninfo'),
        log: log.warn('RPO: toàn bộ orders'),
      },
      (s) => {
        s.phase = 'Mất dữ liệu';
        s.rpo = { label: 'RPO · lỗi DELETE', v: `${fmt(ORD)} đơn`, tone: 'danger' };
        s.rto = { label: 'RTO · từ lúc phát hiện', v: 'không xác định', tone: 'danger' };
      },
    );
  } else if (!tooLate) {
    r.step(
      {
        title: `Replica dừng ở ${hhmm(T + D - 1)}, trước DELETE ${Math.round((1 - D) * 60)} phút`,
        note: (
          <>
            <p>
              Replay đã dừng ở trạng thái lúc {hhmm(T + D - 1)}. Bảng orders có {fmt(ORD - Math.round(perHour * (1 - D)))} đơn: thiếu các đơn
              tạo trong {Math.round((1 - D) * 60)} phút cuối trước sự cố. WAL của chúng đã có sẵn trong <code>pg_wal</code> của replica, chỉ
              chưa áp dụng.
            </p>
          </>
        ),
        code: sh('pg_wal_replay_pause'),
        log: log.os(`replica-delayed: paused at ${hhmm(T + D - 1)}, receive_lsn ${commitLsn}+`),
      },
      (s) => {
        s.phase = 'Khôi phục';
        s.r = { ...s.r, big: `orders: ${fmt(ORD - Math.round(perHour * (1 - D)))}`, active: true };
      },
    );
    r.step(
      {
        title: 'Phát lại nốt, dừng ngay trước DELETE',
        note: (
          <>
            <p>
              Trên delayed replica: đặt <code>recovery_target_xid = '{xid}'</code>, <code>recovery_target_inclusive = off</code>,{' '}
              <code>recovery_target_action = 'pause'</code>, bỏ <code>recovery_min_apply_delay</code>, rồi khởi động lại. Nó phát lại nốt{' '}
              {Math.round((1 - D) * 60)} phút WAL (vài GB, ~5 phút) và dừng đúng trước commit của DELETE.
            </p>
            <p>So với PITR: không phải tải 500 GB, không phải phát lại cả ngày WAL. Đó là giá trị của delayed replica: RTO tính bằng phút.</p>
          </>
        ),
        code: cf('recovery_target_xid', 'recovery_target_action'),
        log: log.ok(`LOG: recovery stopping before commit of transaction ${xid}, time ${tFull}`),
      },
      (s) => {
        advance(s, 6);
        setPh(s, 1, 'done');
        s.applied = T;
        s.restored = { from: T + D - 1, to: T };
        s.r = { ...s.r, big: `orders: ${fmt(ORD)}`, bigTone: 'ok', line: 'pause trước DELETE', lineTone: 'ok', tone: 'ok' };
        s.term = {
          title: 'log của replica-delayed',
          lines: [
            { t: 'LOG:  recovery_min_apply_delay = 0, target xid ' + xid },
            { t: `LOG:  recovery stopping before commit of transaction ${xid},`, tone: 'ok' },
            { t: `      time ${tFull}`, tone: 'ok' },
            { t: 'LOG:  pausing at the end of recovery' },
          ],
        };
      },
    );
    r.step(
      {
        title: 'Kiểm tra và chép về primary',
        note: (
          <>
            <p>
              Như với PITR: đếm dòng, đối chiếu, rồi chép sang bảng tạm trên primary và <code>INSERT … ON CONFLICT DO NOTHING</code>. Sau đó
              dựng lại delayed replica từ đầu (nó đã rời khỏi dòng replication bình thường).
            </p>
          </>
        ),
        code: sh('\\copy orders TO', 'INSERT INTO orders SELECT'),
        log: log.ok(`INSERT 0 ${ORD}`),
      },
      (s) => {
        advance(s, 20);
        setPh(s, 2, 'done');
        setPh(s, 3, 'done');
        s.flow = ['rp'];
        s.pkt = { text: `${fmt(ORD)} dòng`, at: 'rp', tone: 'ok', visible: true };
        s.p = { ...s.p, big: `orders: ${fmt(ORD + newAfter)}`, bigTone: 'ok', line: 'đã khôi phục + đơn mới', lineTone: 'ok', tone: 'ok' };
      },
    );
    r.step(
      {
        title: `Kết quả: mất 0 đơn, khôi phục trong ${dur(rtoMin)}`,
        note: (
          <>
            <p>
              <b>RPO = 0</b>, <b>RTO ≈ {dur(rtoMin)}</b>: nhanh nhất trong bốn chiến lược, <i>với điều kiện</i> phát hiện trong vòng 1 giờ.
              Đổi Inputs "Phát hiện sau" thành 90 phút để thấy điều kiện đó quan trọng thế nào.
            </p>
          </>
        ),
        code: cf('recovery_min_apply_delay'),
        log: log.ok(`RPO 0 · RTO ${dur(rtoMin)}`),
      },
      (s) => {
        s.phase = 'Đã khôi phục';
        s.pkt.visible = false;
        s.flow = [];
        s.rpo = { label: 'RPO · lỗi DELETE', v: '0 đơn', tone: 'ok' };
        s.rto = { label: 'RTO · từ lúc phát hiện', v: dur(rtoMin), tone: 'ok' };
      },
    );
  } else {
    r.step(
      {
        title: `Quá muộn: DELETE đã được áp dụng lúc ${hhmm(T + 1)}`,
        note: (
          <>
            <p>
              Phát hiện lúc {detText}, nhưng replica đã áp dụng DELETE lúc {hhmm(T + 1)}. Bảng orders trên nó: 0 dòng. WAL là nhật ký đi
              tới; không có cách "lùi lại" một replica đã phát lại qua một giao dịch.
            </p>
          </>
        ),
        code: cf('recovery_min_apply_delay'),
        log: log.warn(`replica-delayed: last replayed ${hhmm(T + D - 1)} (> ${tText})`),
      },
      (s) => {
        s.phase = 'Khôi phục';
        s.r = { ...s.r, active: true };
        setPh(s, 1, 'fail');
      },
    );
    r.step(
      {
        title: 'Không có gì để lùi xa hơn',
        note: (
          <>
            <p>
              Delayed replica chỉ cho một <b>cửa sổ</b> đúng bằng độ trễ của nó. Không có base backup, không có WAL archive, nên không có cách
              nào dựng lại trạng thái trước {tText}. Tăng độ trễ lên 24 giờ? Cửa sổ rộng hơn, nhưng failover chậm hơn nữa và vẫn chỉ là một
              cửa sổ.
            </p>
          </>
        ),
        code: cf('recovery_min_apply_delay'),
        log: log.warn('không có base backup, không có WAL archive'),
      },
      (s) => {
        setPh(s, 2, 'fail');
        setPh(s, 3, 'fail');
      },
    );
    r.step(
      {
        title: `Kết quả: mất ${fmt(ORD)} đơn`,
        note: (
          <>
            <p>
              <b>RPO = toàn bộ bảng</b>, chỉ vì phát hiện muộn 30 phút so với độ trễ. Với 10 phút phát hiện, cùng chiến lược này cho RPO 0 và
              RTO 26 phút.
            </p>
          </>
        ),
        code: cf('recovery_min_apply_delay'),
        log: log.warn('RPO: toàn bộ orders'),
      },
      (s) => {
        s.phase = 'Mất dữ liệu';
        s.rpo = { label: 'RPO · lỗi DELETE', v: `${fmt(ORD)} đơn`, tone: 'danger' };
        s.rto = { label: 'RTO · từ lúc phát hiện', v: 'không xác định', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Bài học: phát hiện nhanh là một phần của backup',
        note: (
          <>
            <p>
              Cảnh báo theo <b>dữ liệu</b>, không chỉ theo hạ tầng: số dòng của các bảng quan trọng giảm quá 5% trong 5 phút, số đơn mới mỗi
              giờ lệch xa đường cơ sở. Những cảnh báo đó bắt được lỗi này trong vài phút.
            </p>
            <p>Delayed replica nên là lớp bổ sung cho PITR (RTO nhanh khi kịp), không bao giờ là lớp duy nhất.</p>
          </>
        ),
        code: cf('log_min_duration_statement'),
        log: log.app('alert: orders_rows_total drop > 5% in 5m → page'),
      },
      (s) => {
        s.r = { ...s.r, active: false };
      },
    );
  }

  /* ---------- Lớp còn thiếu (chỉ khi dựa vào replica) ---------- */
  if (st === 'replica' || st === 'delayed') {
    r.step(
      {
        title: 'Lớp còn thiếu: base backup + WAL archive',
        note: (
          <>
            <p>
              Thêm bốn dòng cấu hình trên primary (<code>archive_mode</code>, <code>archive_command</code>, <code>archive_timeout</code>) và
              một job base backup đêm là có PITR. Chi phí: ~150 GB mỗi bản base đã nén, ~120 GB WAL nén mỗi ngày; giữ 2 tuần trên S3 khoảng
              4 TB, vài chục USD mỗi tháng.
            </p>
            <p>
              {st === 'replica'
                ? 'Replica vẫn giữ nguyên vai trò HA; PITR lo phần "quay lại quá khứ". Hai lớp bổ sung cho nhau, không thay thế nhau.'
                : 'Delayed replica vẫn hữu ích như đường tắt khi phát hiện kịp; PITR là lưới an toàn khi không kịp.'}
            </p>
          </>
        ),
        code: cf('archive_mode', 'archive_timeout'),
        log: log.app('đề xuất: pgBackRest full 02:00 + archive-push, retention-full=2'),
      },
      (s) => {
        s.pkt.visible = false;
        s.term = {
          title: 'postgresql.conf (primary) · thêm',
          lines: [
            { t: 'archive_mode = on          # cần restart' },
            { t: "archive_command = 'pgbackrest --stanza=shop archive-push %p'" },
            { t: 'archive_timeout = 60s' },
            { t: '' },
            { t: '# cron 02:00' },
            { t: 'pgbackrest --stanza=shop --type=full backup', tone: 'ok' },
          ],
        };
      },
    );
  }

  /* ---------- So sánh ---------- */
  r.step(
    {
      title: 'So sánh bốn chiến lược',
      note: (
        <>
          <p>
            Không chiến lược nào thắng ở mọi cột: replica cho RTO tốt nhất khi máy chết, PITR là thứ duy nhất trả lời được "dữ liệu lúc X giờ"
            cho bất kỳ X nào, delayed replica nhanh nhất khi kịp, dump tiện cho từng bảng. Hệ thống thật thường dùng: replica (HA) + base
            backup và WAL archive (PITR) + đôi khi delayed replica hoặc dump định kỳ để lưu trữ dài hạn.
          </p>
          <p>
            Snapshot đĩa (EBS, LVM) là một dạng base backup: nhanh, nhưng phải nhất quán (chụp đồng thời mọi volume, hoặc bọc bằng{' '}
            <code>pg_backup_start()</code>/<code>pg_backup_stop()</code>), muốn PITR vẫn cần WAL archive, và nếu nằm cùng tài khoản cloud thì
            một người có quyền xoá DB cũng xoá được snapshot.
          </p>
        </>
      ),
      code: sh('pgbackrest --stanza=shop --type=full', 'pg_dump -Fc'),
      log: log.app('so sánh: RPO/RTO cho hỏng phần cứng và lỗi người'),
    },
    (s) => {
      s.phase = 'Rút ra';
      s.pkt.visible = false;
      s.flow = [];
      s.term = {
        title: `Lỗi DELETE lúc ${tText}, phát hiện sau ${late ? '90' : '10'} phút`,
        lines: [
          { t: '                    hỏng máy        lỗi người (RPO / RTO)' },
          { t: `pg_dump hằng đêm    24 giờ / 6–8 h  ${fmt(lostDump)} đơn / 46 phút`, tone: 'danger' },
          { t: `base + WAL (PITR)   1 phút / 1–2 h  0 đơn / ${dur(night ? 151 : 100)}`, tone: 'ok' },
          { t: 'chỉ có replica      vài ms / 30 s   toàn bộ bảng / không rõ', tone: 'danger' },
          {
            t: `delayed 1 giờ       vài ms / 10 ph  ${late ? 'toàn bộ bảng / không rõ' : '0 đơn / 26 phút'}`,
            tone: late ? 'danger' : 'ok',
          },
        ],
      };
    },
  );

  /* ---------- Diễn tập ---------- */
  r.step(
    {
      title: 'Backup chưa từng thử khôi phục = chưa có backup',
      note: (
        <>
          <p>
            Những thứ chỉ lộ ra khi khôi phục thật: <code>archive_command</code> kiểu <code>cp … || true</code> nuốt lỗi khiến chuỗi WAL thủng
            lỗ; retention xoá mất base backup cũ cùng WAL của nó; khoá giải mã nằm trong chính máy đã chết; RTO thật gấp 3 lần ước tính vì
            chưa ai đo tốc độ tải từ S3.
          </p>
          <p>
            Cách làm: job <b>diễn tập tự động</b> mỗi tuần dựng máy tạm, khôi phục bản mới nhất về một thời điểm ngẫu nhiên, chạy kiểm tra (đếm
            dòng, <code>pg_amcheck</code>, truy vấn nghiệp vụ), ghi lại thời gian làm RTO thực tế rồi xoá máy. Thêm <code>pgbackrest verify</code>{' '}
            (kiểm checksum file trong kho), data checksums bật lúc initdb, mã hoá kho, và quy tắc <b>3-2-1</b>: 3 bản, 2 loại lưu trữ, 1 bản ở
            nơi khác (tài khoản/region khác, bật object lock để không ai xoá được).
          </p>
        </>
      ),
      code: sh('pgbackrest --stanza=shop --pg1-path', 'tail -f'),
      log: log.ok('restore-drill: 2026-11-28 OK, RTO đo được 1h47m, orders đối chiếu khớp'),
    },
    (s) => {
      s.term = {
        title: 'restore-drill (CronJob mỗi Chủ nhật)',
        lines: [
          { t: '[drill] target: random time in last 7 days → 2026-11-27 16:42:10+07' },
          { t: '[drill] restore 500GB: 24m31s · replay 61 GB WAL: 29m02s' },
          { t: '[drill] pg_amcheck --all: 0 corruption', tone: 'ok' },
          { t: '[drill] orders@16:42 = 8301977, khớp báo cáo nghiệp vụ', tone: 'ok' },
          { t: '[drill] RTO đo được: 1h03m (mục tiêu ≤ 2h)', tone: 'ok' },
          { t: '[drill] push metric backup_restore_drill_success=1' },
        ],
      };
    },
  );

  /* ---------- Giám sát ---------- */
  r.step(
    {
      title: 'Job kiểm tra: backup mới nhất còn mới không?',
      note: (
        <>
          <p>
            Backup hỏng thường hỏng <b>im lặng</b>: hết hạn credential S3, đĩa đầy, CronJob bị xoá khi chuyển cluster. Job chạy mỗi 15 phút đọc{' '}
            <code>pgbackrest info</code>: bản mới nhất cũ hơn 26 giờ (lịch 24 giờ + dư) là báo động. Đọc <code>pg_stat_archiver</code>: WAL
            không được archive trong 5 phút, hoặc <code>last_failed_time</code> mới hơn <code>last_archived_time</code>, là chuỗi WAL đang có
            nguy cơ đứt.
          </p>
          <p>
            Khi archive_command lỗi, PostgreSQL giữ WAL trong <code>pg_wal</code> và thử lại mãi: không mất WAL, nhưng đĩa đầy dần, và đầy là
            primary dừng. Cảnh báo này cứu cả backup lẫn production.
          </p>
        </>
      ),
      code: 'backupcheck:@info,@age,@archiver,@alert',
      log: log.warn('ALERT BackupTooOld: backup 20261128-020001F đã 50.2 giờ tuổi'),
    },
    (s) => {
      s.term = {
        title: 'backupcheck: ví dụ khi có sự cố',
        lines: [
          { t: '[backupcheck] pgbackrest info: last = 20261128-020001F', tone: 'danger' },
          { t: '[backupcheck] ALERT backup đã 50.2 giờ tuổi (> 26h)', tone: 'danger' },
          { t: '[backupcheck] pg_stat_archiver: failed_count=213,', tone: 'danger' },
          { t: '              last_failed_wal=0000000100000070000000A3', tone: 'danger' },
          { t: '[backupcheck] ALERT archive_command đang lỗi', tone: 'danger' },
          { t: '' },
          { t: 'nguyên nhân: S3 credential hết hạn 28/11 03:12' },
        ],
      };
    },
  );

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Chiến lược <b>{NAME[st]}</b>, sự cố lúc <b>{tText}</b>, phát hiện sau <b>{late ? '90' : '10'} phút</b>.
          </p>
          <ul>
            <li>PITR = base backup + chuỗi WAL liền mạch: khôi phục về bất kỳ thời điểm nào, dừng chính xác theo xid/LSN/thời gian.</li>
            <li>Replica bảo vệ khỏi máy chết, không bảo vệ khỏi lệnh sai. Delayed replica chỉ cho một cửa sổ bằng độ trễ.</li>
            <li>Khôi phục ra máy mới, kiểm tra, chép đúng phần mất về; đừng restore đè primary.</li>
            <li>RTO bị chi phối bởi tải base backup và phát lại WAL: đo nó bằng diễn tập, đừng đoán.</li>
          </ul>
          <p>
            Thử đổi Inputs: <i>pg_dump hằng đêm</i> để thấy RPO 12–24 giờ; <i>chỉ có replica</i> để thấy vì sao replica không phải backup;{' '}
            <i>delayed replica + phát hiện sau 90 phút</i>; và sự cố <i>01:55</i> để thấy RTO của PITR tăng khi base backup cũ.
          </p>
        </>
      ),
      code: pick({ pitr: cf('archive_mode', 'archive_timeout'), dump: sh('pg_dump -Fc'), replica: cf('primary_conninfo'), delayed: cf('recovery_min_apply_delay') }),
      log: log.ok('done'),
    },
    (s) => {
      s.phase = 'Tổng kết';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const X0 = 70;
const PXH = 17.5; // px mỗi giờ
const hx = (h: number) => X0 + Math.max(0, Math.min(48, h)) * PXH;
const AXIS_Y = 122;

const PKT: Record<Where, [number, number]> = { pm: [312, 200], mr: [647, 200], pr: [480, 200], rp: [480, 275] };
const WIRE: Record<Where, [[number, number], [number, number]]> = {
  pm: [
    [270, 200],
    [355, 200],
  ],
  mr: [
    [605, 200],
    [690, 200],
  ],
  pr: [
    [270, 200],
    [690, 200],
  ],
  rp: [
    [690, 275],
    [270, 275],
  ],
};

const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '15px', whiteSpace: 'pre', overflow: 'hidden' };

function NodeBox({ x, n }: { x: number; n: NodeV }) {
  return (
    <Box x={x} y={158} w={250} h={134} title={n.title} sub={n.sub} tone={n.tone} active={n.active} dim={n.dim} dashed={n.dashed}>
      <text x={12} y={74} fontSize={16} fontWeight={700} className={`mono tone-${n.bigTone} tone-text`}>
        {n.big}
      </text>
      {n.line && (
        <text x={12} y={100} fontSize={12} className={`mono ${n.lineTone ? `tone-${n.lineTone} tone-text` : ''}`} style={n.lineTone ? undefined : { fill: 'var(--muted)' }}>
          {n.line}
        </text>
      )}
    </Box>
  );
}

const PH_COLOR: Record<PhaseSt, string> = { todo: 'var(--line-2)', run: 'var(--c-app)', done: 'var(--c-ok)', fail: 'var(--c-danger)' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const st = String(inputs.strategy ?? 'pitr') as Strategy;
  const night = inputs.incident === 'night';
  const late = inputs.detect === 'late';
  const T = night ? 25 + 55 / 60 + 7 / 3600 : 38 + 3 / 60 + 12 / 3600;
  const D = late ? 1.5 : 10 / 60;
  const repl = st === 'replica' || st === 'delayed';
  const maxMin = Math.max(1, ...s.phases.map((p) => p.min));
  const backupW = st === 'dump' ? 1.67 * PXH : PXH;

  return (
    <Stage label="Mô phỏng backup và khôi phục về một thời điểm">
      <Label x={20} y={28} size={18} weight={700}>
        {`Chiến lược: ${NAME[st]}`}
      </Label>
      <g>
        <rect x={500} y={12} width={150} height={22} rx={11} className="tone-dns" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
        <text x={575} y={27} textAnchor="middle" fontSize={12} className="mono tone-dns tone-text">
          {s.phase}
        </text>
      </g>
      <Label x={940} y={28} size={14} anchor="end" mono>
        {`${day(s.now)} ${hhmm(s.now)} (+07)`}
      </Label>

      {/* ----- Dòng thời gian 48 giờ ----- */}
      <Label x={20} y={81} size={11} mono tone="muted">
        backup
      </Label>
      <Label x={20} y={105} size={11} mono tone="muted">
        {repl ? 'replica' : 'WAL'}
      </Label>
      <line x1={X0} x2={hx(48)} y1={AXIS_Y} y2={AXIS_Y} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      {[0, 6, 12, 18, 24, 30, 36, 42, 48].map((h) => (
        <g key={h}>
          <line x1={hx(h)} x2={hx(h)} y1={AXIS_Y - 3} y2={AXIS_Y + 3} style={{ stroke: 'var(--line-2)' }} />
          <text x={hx(h)} y={AXIS_Y + 16} textAnchor="middle" fontSize={10.5} className="mono" style={{ fill: 'var(--muted)' }}>
            {h === 0 ? '29/11 00h' : h === 24 ? '30/11 00h' : h === 48 ? '24h' : `${String(h % 24).padStart(2, '0')}h`}
          </text>
        </g>
      ))}

      {/* backup */}
      {repl ? (
        <line x1={X0} x2={hx(48)} y1={78} y2={78} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 5' }} />
      ) : (
        s.backups.map((b) => (
          <rect key={b} x={hx(b)} y={70} width={backupW} height={14} rx={3} className="tone-hw" style={{ fill: 'var(--tone)', stroke: 'var(--tone)', opacity: b === base(s, night) ? 1 : 0.55 }} />
        ))
      )}

      {/* WAL / replica lane */}
      {st === 'pitr' && s.walTo !== null && (
        <rect x={X0} y={94} width={hx(s.walTo) - X0} height={14} rx={3} className="tone-kernel" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'width var(--dur)' }} />
      )}
      {repl && s.applied !== null && (
        <>
          <rect x={X0} y={94} width={hx(s.applied) - X0} height={14} rx={3} className="tone-net" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'width var(--dur)' }} />
          {st === 'delayed' && s.now > s.applied && (
            <rect
              x={hx(s.applied)}
              y={94}
              width={Math.max(0, hx(s.now) - hx(s.applied))}
              height={14}
              rx={3}
              className="tone-dns"
              style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '3 3', transition: 'all var(--dur)' }}
            />
          )}
        </>
      )}
      {st === 'dump' && (
        <text x={hx(30)} y={105} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          không lưu gì giữa hai lần dump
        </text>
      )}
      {s.restored && (
        <rect
          x={hx(s.restored.from)}
          y={109}
          width={Math.max(2, hx(s.restored.to) - hx(s.restored.from))}
          height={5}
          rx={2}
          className="tone-ok"
          style={{ fill: 'var(--tone)', transition: 'width var(--dur)' }}
        />
      )}

      {/* sự cố, phát hiện, bây giờ */}
      {s.incident && (
        <g className="tone-danger">
          <line x1={hx(T)} x2={hx(T)} y1={56} y2={AXIS_Y} style={{ stroke: 'var(--tone)', strokeWidth: 2.2 }} />
          <text x={hx(T) - 4} y={58} textAnchor="end" fontSize={12} fontWeight={700} className="mono tone-text">
            DELETE {night ? '01:55' : '14:03'}
          </text>
        </g>
      )}
      {s.detect && (
        <g className="tone-dns">
          <line x1={hx(T + D)} x2={hx(T + D)} y1={56} y2={AXIS_Y} style={{ stroke: 'var(--tone)', strokeWidth: 1.8, strokeDasharray: '4 3' }} />
          <text x={hx(T + D) + 4} y={58} fontSize={12} className="mono tone-text">
            phát hiện {hhmm(T + D)}
          </text>
        </g>
      )}
      {s.target && <path d={`M${hx(T) - 1},${AXIS_Y - 2} l-6,-9 l12,0 z`} className="tone-ok" style={{ fill: 'var(--tone)' }} />}
      <g style={{ transform: `translateX(${hx(s.now)}px)`, transition: 'transform var(--dur)' }}>
        <line x1={0} x2={0} y1={64} y2={AXIS_Y + 4} style={{ stroke: 'var(--text)', strokeWidth: 1, opacity: 0.6 }} />
        <text x={0} y={150} textAnchor="middle" fontSize={11} className="mono">
          bây giờ {hhmm(s.now)}
        </text>
      </g>

      {/* ----- Máy & kho ----- */}
      <NodeBox x={20} n={s.p} />
      {s.m ? (
        <NodeBox x={355} n={s.m} />
      ) : (
        <>
          <Label x={480} y={176} size={13} anchor="middle" tone="muted">
            streaming replication
          </Label>
          <Label x={480} y={236} size={13} anchor="middle" tone="muted">
            không có kho backup nào
          </Label>
        </>
      )}
      <NodeBox x={690} n={s.r} />
      {(['pm', 'mr', 'pr', 'rp'] as Where[]).map((w) =>
        s.flow.includes(w) && (w !== 'pr' || repl) ? (
          <Wire key={w} from={WIRE[w][0]} to={WIRE[w][1]} arrow="end" active tone={w === 'rp' ? 'ok' : w === 'mr' ? 'hw' : 'kernel'} />
        ) : null,
      )}
      <Packet key="pkt" x={PKT[s.pkt.at][0]} y={PKT[s.pkt.at][1]} visible={s.pkt.visible} layers={[{ text: s.pkt.text, tone: s.pkt.tone }]} />

      {/* ----- Terminal ----- */}
      <Html x={20} y={300} w={540} h={232}>
        <div style={{ height: '100%', border: '1.5px solid var(--line-2)', borderRadius: 10, background: 'var(--panel-2)', padding: '5px 10px', overflow: 'hidden' }}>
          <div style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 3 }}>{s.term.title}</div>
          {s.term.lines.map((l, i) => (
            <div key={i} style={{ ...mono, color: l.tone ? `var(--c-${l.tone})` : undefined, fontWeight: l.tone ? 600 : 400 }}>
              {l.t || ' '}
            </div>
          ))}
        </div>
      </Html>

      {/* ----- RPO / RTO + các bước ----- */}
      <Html x={575} y={300} w={365} h={232}>
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 6, overflow: 'hidden' }}>
          <div style={{ display: 'flex', gap: 8 }}>
            {[s.rpo, s.rto].map((t, i) => (
              <div
                key={i}
                style={{
                  flex: 1,
                  border: `1.5px solid ${t ? `var(--c-${t.tone})` : 'var(--line-2)'}`,
                  borderRadius: 10,
                  padding: '3px 8px',
                  background: 'var(--panel-2)',
                  minWidth: 0,
                }}
              >
                <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden' }}>{t ? t.label : i === 0 ? 'RPO · dữ liệu mất' : 'RTO · thời gian chạy lại'}</div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 17, fontWeight: 700, color: t ? `var(--c-${t.tone})` : 'var(--muted)', whiteSpace: 'nowrap' }}>
                  {t ? t.v : '?'}
                </div>
              </div>
            ))}
          </div>
          <div style={{ border: '1.5px solid var(--line-2)', borderRadius: 10, padding: '4px 8px', flex: 1, background: 'var(--panel-2)' }}>
            <div style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 2 }}>Các bước khôi phục</div>
            {s.phases.length === 0 && <div style={{ fontSize: 13, color: 'var(--muted)' }}>(chưa có sự cố)</div>}
            {s.phases.map((p, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, height: 21 }}>
                <div style={{ width: 160, fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', color: p.st === 'todo' ? 'var(--muted)' : undefined }}>{p.name}</div>
                <div style={{ flex: 1, height: 9, borderRadius: 5, background: 'var(--bg)', border: '1px solid var(--line-2)', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${p.min ? Math.max(6, (p.min / maxMin) * 100) : 100}%`,
                      height: '100%',
                      background: PH_COLOR[p.st],
                      opacity: p.st === 'todo' ? 0.5 : 1,
                      transition: 'all var(--dur)',
                    }}
                  />
                </div>
                <div style={{ width: 46, textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 11.5, color: p.st === 'fail' ? 'var(--c-danger)' : undefined }}>
                  {p.st === 'fail' ? 'hỏng' : p.min ? `${p.min}'` : '?'}
                </div>
              </div>
            ))}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/** Bản base backup được dùng để khôi phục (tô đậm). */
function base(s: S, night: boolean) {
  return night ? 2 : s.backups.includes(26) ? 26 : 2;
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần backup khôi phục được về một thời điểm?</h2>
      <p>
        Phần lớn sự cố mất dữ liệu không đến từ ổ đĩa hỏng mà từ <b>thay đổi hợp lệ nhưng sai</b>: DELETE/UPDATE thiếu WHERE, migration lỗi,
        bug ghi đè dữ liệu, ransomware. Với database, đó là những giao dịch bình thường, nên replica, RAID, synchronous commit đều chép chúng đi
        trung thành. Thứ duy nhất cứu được là một bản sao của <b>quá khứ</b>, và tốt nhất là quá khứ ở đúng giây ngay trước lỗi.
      </p>
      <p>
        Bài <a href="#/lesson/wal-recovery">WAL & khôi phục sau sự cố</a> nói về crash recovery trong một máy: phát lại WAL từ checkpoint gần
        nhất để về trạng thái nhất quán <i>mới nhất</i>. PITR dùng cùng cơ chế redo, nhưng từ một base backup cũ và dừng ở <i>thời điểm bạn
        chọn</i>.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Base backup</b> (<code>pg_basebackup</code>, pgBackRest, WAL-G, Barman): chép file dữ liệu trong lúc DB chạy, kèm backup_label ghi
          LSN bắt đầu. Bản thân nó không nhất quán; cần WAL tới điểm kết thúc backup.
        </li>
        <li>
          <b>WAL archive</b>: <code>archive_mode = on</code> + <code>archive_command</code> (hoặc <code>archive_library</code> từ PG15) đẩy từng
          segment 16 MB lên kho khi đầy; <code>archive_timeout</code> giới hạn độ cũ khi ít ghi. Chuỗi phải liền mạch.
        </li>
        <li>
          <b>Khôi phục</b>: chép base backup ra máy mới, đặt <code>restore_command</code> và một mục tiêu (<code>recovery_target_time</code>,{' '}
          <code>_xid</code>, <code>_lsn</code>, <code>_name</code> hoặc <code>'immediate'</code>), tạo <code>recovery.signal</code>, khởi động.
          Tới đích thì <code>pause</code> (mặc định), <code>promote</code> hoặc <code>shutdown</code>.
        </li>
        <li>
          <b>Timeline</b>: promote sau PITR tạo timeline mới (file <code>00000002.history</code>), để WAL của "lịch sử mới" không lẫn với lịch sử
          cũ trong kho.
        </li>
      </ul>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>RPO khi máy chết</th>
            <th>Cứu lỗi người</th>
            <th>RTO điển hình (500 GB)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>pg_dump hằng đêm</td>
            <td>tới 24 giờ</td>
            <td>về 02:00, mất phần sau</td>
            <td>6–8 giờ cả DB; nhanh nếu chỉ 1 bảng</td>
          </tr>
          <tr>
            <td>Base backup + WAL archive</td>
            <td>≤ archive_timeout</td>
            <td>về bất kỳ giây nào</td>
            <td>tải backup + phát lại WAL: 1–3 giờ</td>
          </tr>
          <tr>
            <td>Streaming replica</td>
            <td>vài ms (0 nếu sync)</td>
            <td>không</td>
            <td>~30 giây (failover)</td>
          </tr>
          <tr>
            <td>Delayed replica (1h)</td>
            <td>vài ms</td>
            <td>chỉ nếu phát hiện &lt; 1 giờ</td>
            <td>vài chục phút</td>
          </tr>
          <tr>
            <td>Snapshot đĩa</td>
            <td>tới chu kỳ snapshot</td>
            <td>về lúc chụp (PITR nếu có WAL)</td>
            <td>nhanh, nhưng đọc lần đầu chậm (lazy load)</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Có replica rồi"</b>: replica là HA, không phải backup.
        </li>
        <li>
          <b>Chưa bao giờ thử restore</b>: không biết backup có đủ không, không biết RTO thật. Diễn tập tự động hằng tuần.
        </li>
        <li>
          <b>archive_command nuốt lỗi</b> (<code>cp %p … || true</code>, script không trả mã lỗi): PostgreSQL tưởng đã archive, xoá WAL, chuỗi thủng
          mà không ai biết. Lệnh phải trả về khác 0 khi thất bại và không được ghi đè file đã có.
        </li>
        <li>
          <b>Retention quá ngắn</b>: chỉ giữ 1 base backup thì sự cố ngay trước giờ backup không còn bản nào phù hợp.
        </li>
        <li>
          <b>Restore đè lên primary</b>: mất mọi ghi hợp lệ sau sự cố. Khôi phục ra máy khác rồi chép phần cần.
        </li>
        <li>
          <b>Máy khôi phục vẫn bật archive_mode</b>: đẩy WAL của nó vào kho production.
        </li>
        <li>
          <b>Múi giờ</b> trong <code>recovery_target_time</code>: luôn ghi rõ offset (<code>+07</code>), nếu không nó được hiểu theo TimeZone của
          máy khôi phục.
        </li>
        <li>
          <b>Kho backup cùng tài khoản, cùng quyền</b> với production: kẻ tấn công (hoặc script sai) xoá được cả hai. Dùng tài khoản riêng, object
          lock, mã hoá; khoá giải mã cất ở nơi khác.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`SELECT * FROM pg_stat_archiver;              -- archived_count, last_failed_wal
SELECT pg_walfile_name(pg_current_wal_lsn());  -- segment đang ghi
SELECT pg_switch_wal();                        -- ép đóng segment hiện tại
pgbackrest --stanza=shop info                  -- các bản backup, khoảng WAL có trong kho
pgbackrest --stanza=shop check                 -- thử archive một segment
pgbackrest --stanza=shop verify                -- kiểm checksum file trong kho
pg_verifybackup /backup/base                   -- kiểm bản pg_basebackup theo manifest
pg_waldump --start=6E/5C000000 <dir> | grep COMMIT   -- tìm xid/LSN của giao dịch
SELECT pg_wal_replay_pause();                  -- trên replica/máy khôi phục`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/replication">Replication</a>, <a href="#/lesson/transactions-acid">Transaction & ACID</a> (durability
        trong một máy), <a href="#/lesson/multi-region-failover">Failover đa vùng</a>, <a href="#/lesson/slo-alerting">SLO & cảnh báo</a> (cảnh
        báo theo dữ liệu, không chỉ hạ tầng).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'backup-pitr',
  section: 'db',
  order: 526,
  level: 'Middle',
  title: 'Backup & khôi phục về một thời điểm (PITR)',
  short: 'Backup & PITR',
  summary:
    'Lỡ chạy DELETE không WHERE lúc 14:03: khôi phục từ base backup cộng phát lại WAL tới ngay trước lệnh đó. RPO, RTO, backup logic vs vật lý, và vì sao backup chưa thử khôi phục là chưa có backup.',
  code: [
    { name: 'pitr.sh', lang: 'shell', source: SH, caption: 'Backup hằng đêm và các bước khôi phục (pgBackRest, PostgreSQL 17)' },
    { name: 'postgresql.conf', lang: 'text', source: CONF, caption: 'Archive WAL trên primary, mục tiêu khôi phục, delayed replica' },
    { name: 'backupcheck', lang: 'go', source: '', variants: CHECK, caption: 'Job cảnh báo khi backup hoặc WAL archive quá hạn' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'pitr', label: 'Base backup + WAL archive' },
        { value: 'dump', label: 'pg_dump hằng đêm' },
        { value: 'replica', label: 'Chỉ có replica' },
        { value: 'delayed', label: 'Delayed replica 1 giờ' },
      ],
    },
    {
      key: 'incident',
      label: 'Thời điểm sự cố',
      type: 'select',
      options: [
        { value: 'day', label: '14:03 (12 giờ sau backup)' },
        { value: 'night', label: '01:55 (ngay trước backup đêm)' },
      ],
    },
    {
      key: 'detect',
      label: 'Phát hiện sau',
      type: 'select',
      options: [
        { value: 'fast', label: '10 phút (có cảnh báo)' },
        { value: 'late', label: '90 phút (khách báo)' },
      ],
    },
  ],
  defaults: { strategy: 'pitr', incident: 'day', detect: 'fast' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Primary / ứng dụng' },
    { tone: 'hw', label: 'Base backup / dump' },
    { tone: 'kernel', label: 'WAL' },
    { tone: 'dns', label: 'Phát hiện / delayed replica' },
    { tone: 'ok', label: 'Đã khôi phục' },
    { tone: 'danger', label: 'Sự cố / mất dữ liệu' },
  ],
};

export default lesson;
