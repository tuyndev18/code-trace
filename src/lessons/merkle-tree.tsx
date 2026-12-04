import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

const N = 1_000_000;
/** Kích thước ước lượng: md5 16 B, một hash dòng (id + md5) 24 B, một dòng đầy đủ ~200 B. */
const HASH_B = 16;
const ROWHASH_B = 24;
const ROW_B = 200;

type Scenario = 'one' | 'cluster' | 'scattered' | 'many';

const SCENARIO_KEYS: Record<Scenario, number[]> = {
  one: [412_337],
  cluster: [412_300, 412_301, 412_302, 412_303, 412_304],
  scattered: [37_120, 205_881, 412_337, 640_002, 911_574],
  many: Array.from({ length: 200 }, (_, i) => 2_500 + i * 4_999),
};

const SCENARIO_TEXT: Record<Scenario, string> = {
  one: '1 dòng lệch (một update bị mất)',
  cluster: '5 dòng lệch dồn một chỗ (một batch lỗi)',
  scattered: '5 dòng lệch rải rác',
  many: '200 dòng lệch rải khắp bảng',
};

function fnv(str: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function buildLevels(leaves: string[]): string[][] {
  const levels = [leaves];
  let cur = leaves;
  while (cur.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(fnv(cur[i] + cur[i + 1]));
    levels.push(next);
    cur = next;
  }
  return levels;
}

type St = 'same' | 'diff';

interface S {
  d: number;
  hA: string[][];
  hB: string[][];
  /** Số tầng (tính từ lá) đã tính xong ở mỗi bên. */
  builtA: number;
  builtB: number;
  status: Record<string, St>;
  /** Tầng thấp nhất đã so (k, lá = 0); null nếu chưa đi xuống. */
  lowest: number | null;
  path: string[];
  showBuckets: boolean;
  msg: string;
  dir: 'ab' | 'ba' | 'none';
  hashes: number;
  trips: number;
  rowsCmp: number;
  rowsFixed: number;
  naive: boolean;
  note: string;
}

const fmt = (v: number) => v.toLocaleString('vi-VN');
function fmtBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}
const bytesOf = (s: S) => s.hashes * HASH_B + s.rowsCmp * ROWHASH_B + s.rowsFixed * ROW_B;

/* ---------------- Code ---------------- */

const SQL = `-- reconcile.sql: chạy trên CẢ HAI database với cùng tham số
SET TIME ZONE 'UTC';                        -- timestamptz in ra giống nhau
BEGIN ISOLATION LEVEL REPEATABLE READ;      -- một snapshot cho cả lần quét

-- 1) Hash lá: mỗi bucket là một dải id liên tiếp
SELECT (id - 1) / :bucket_size               AS bucket,
       count(*)                              AS n,
       md5(string_agg(row(id, status, amount, updated_at)::text,
                      ',' ORDER BY id))      AS hash   -- ORDER BY bắt buộc
FROM orders
GROUP BY 1
ORDER BY 1;

-- 2) Bucket lệch: hash từng dòng để tìm đúng id
SELECT id, md5(row(id, status, amount, updated_at)::text) AS h
FROM orders
WHERE id >  :bucket * :bucket_size
  AND id <= (:bucket + 1) * :bucket_size
ORDER BY id;
COMMIT;
`;

const MERKLE: CodeFile['variants'] = {
  go: {
    file: 'merkle.go',
    source: `// merkle.go: leaves[i] = hash bucket i (từ reconcile.sql), len(leaves) = 2^depth
func Build(leaves [][]byte) [][][]byte { «build»
	levels := [][][]byte{leaves} «leaf»
	for cur := leaves; len(cur) > 1; cur = levels[len(levels)-1] { «build»
		next := make([][]byte, len(cur)/2)
		for i := range next {
			h := sha256.Sum256(append(append([]byte{}, cur[2*i]...), cur[2*i+1]...)) «parent»
			next[i] = h[:] «parent»
		}
		levels = append(levels, next)
	}
	return levels // levels[depth][0] là root
}

// Diff: đi từ root xuống, mỗi tầng 1 round-trip, chỉ hỏi các nút đang lệch
func Diff(ctx context.Context, local [][][]byte, peer Peer) ([]int, error) { «compare»
	todo, diff := []int{0}, []int{}
	for lvl := len(local) - 1; lvl >= 0 && len(todo) > 0; lvl-- {
		remote, err := peer.Hashes(ctx, lvl, todo) «compare»
		if err != nil {
			return nil, err
		}
		var next []int
		for j, i := range todo {
			if bytes.Equal(local[lvl][i], remote[j]) { «prune»
				continue // giống nhau: bỏ qua cả nhánh con «prune»
			}
			if lvl == 0 {
				diff = append(diff, i) // bucket lệch: đồng bộ dải khoá này «fetch»
			} else {
				next = append(next, 2*i, 2*i+1)
			}
		}
		todo = next
	}
	return diff, nil
}
`,
  },
  node: {
    file: 'merkle.ts',
    source: `// merkle.ts: leaves[i] = hash bucket i (từ reconcile.sql), leaves.length = 2^depth
import { createHash } from "node:crypto";

export function build(leaves: Buffer[]): Buffer[][] { «build»
  const levels: Buffer[][] = [leaves]; «leaf»
  for (let cur = leaves; cur.length > 1; cur = levels[levels.length - 1]) { «build»
    const next: Buffer[] = [];
    for (let i = 0; i < cur.length; i += 2)
      next.push(createHash("sha256").update(cur[i]).update(cur[i + 1]).digest()); «parent»
    levels.push(next);
  }
  return levels; // levels.at(-1)[0] là root
}

// diff: đi từ root xuống, mỗi tầng 1 round-trip, chỉ hỏi các nút đang lệch
export async function diff(local: Buffer[][], peer: Peer): Promise<number[]> { «compare»
  let todo = [0];
  const out: number[] = [];
  for (let lvl = local.length - 1; lvl >= 0 && todo.length > 0; lvl--) {
    const remote = await peer.hashes(lvl, todo); «compare»
    const next: number[] = [];
    todo.forEach((i, j) => {
      if (local[lvl][i].equals(remote[j])) return; // giống: bỏ cả nhánh con «prune»
      if (lvl === 0) out.push(i); // bucket lệch: đồng bộ dải khoá này «fetch»
      else next.push(2 * i, 2 * i + 1);
    });
    todo = next;
  }
  return out;
}
`,
  },
  java: {
    file: 'Merkle.java',
    source: `// Merkle.java: leaves.get(i) = hash bucket i (từ reconcile.sql), size = 2^depth
static List<List<byte[]>> build(List<byte[]> leaves) throws Exception { «build»
    List<List<byte[]>> levels = new ArrayList<>(List.of(leaves)); «leaf»
    for (List<byte[]> cur = leaves; cur.size() > 1; cur = levels.getLast()) { «build»
        List<byte[]> next = new ArrayList<>();
        for (int i = 0; i < cur.size(); i += 2) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            md.update(cur.get(i)); md.update(cur.get(i + 1)); «parent»
            next.add(md.digest()); «parent»
        }
        levels.add(next);
    }
    return levels; // levels.getLast().get(0) là root
}

// diff: đi từ root xuống, mỗi tầng 1 round-trip, chỉ hỏi các nút đang lệch
static List<Integer> diff(List<List<byte[]>> local, Peer peer) { «compare»
    List<Integer> todo = List.of(0), out = new ArrayList<>();
    for (int lvl = local.size() - 1; lvl >= 0 && !todo.isEmpty(); lvl--) {
        List<byte[]> remote = peer.hashes(lvl, todo); «compare»
        List<Integer> next = new ArrayList<>();
        for (int j = 0; j < todo.size(); j++) {
            int i = todo.get(j);
            if (Arrays.equals(local.get(lvl).get(i), remote.get(j))) continue; // giống: bỏ cả nhánh «prune»
            if (lvl == 0) out.add(i); // bucket lệch: đồng bộ dải khoá này «fetch»
            else { next.add(2 * i); next.add(2 * i + 1); }
        }
        todo = next;
    }
    return out;
}
`,
  },
  csharp: {
    file: 'Merkle.cs',
    source: `// Merkle.cs: leaves[i] = hash bucket i (từ reconcile.sql), Length = 2^depth
static List<byte[][]> Build(byte[][] leaves) «build»
{
    var levels = new List<byte[][]> { leaves }; «leaf»
    for (var cur = leaves; cur.Length > 1; cur = levels[^1]) «build»
    {
        var next = new byte[cur.Length / 2][];
        for (int i = 0; i < next.Length; i++)
            next[i] = SHA256.HashData([.. cur[2 * i], .. cur[2 * i + 1]]); «parent»
        levels.Add(next);
    }
    return levels; // levels[^1][0] là root
}

// Diff: đi từ root xuống, mỗi tầng 1 round-trip, chỉ hỏi các nút đang lệch
static async Task<List<int>> Diff(List<byte[][]> local, IPeer peer) «compare»
{
    List<int> todo = [0], diff = [];
    for (int lvl = local.Count - 1; lvl >= 0 && todo.Count > 0; lvl--)
    {
        byte[][] remote = await peer.HashesAsync(lvl, todo); «compare»
        var next = new List<int>();
        for (int j = 0; j < todo.Count; j++)
        {
            int i = todo[j];
            if (local[lvl][i].AsSpan().SequenceEqual(remote[j])) continue; // giống: bỏ cả nhánh «prune»
            if (lvl == 0) diff.Add(i); // bucket lệch: đồng bộ dải khoá này «fetch»
            else next.AddRange([2 * i, 2 * i + 1]);
        }
        todo = next;
    }
    return diff;
}
`,
  },
  rust: {
    file: 'merkle.rs',
    source: `// merkle.rs: leaves[i] = hash bucket i (từ reconcile.sql), len = 2^depth; crate sha2
use sha2::{Digest, Sha256};
type H = [u8; 32];

fn build(leaves: Vec<H>) -> Vec<Vec<H>> { «build»
    let mut levels = vec![leaves]; «leaf»
    while levels.last().unwrap().len() > 1 { «build»
        let next: Vec<H> = levels.last().unwrap()
            .chunks(2)
            .map(|p| Sha256::new().chain_update(p[0]).chain_update(p[1]).finalize().into()) «parent»
            .collect();
        levels.push(next);
    }
    levels // levels.last()[0] là root
}

// diff: đi từ root xuống, mỗi tầng 1 round-trip, chỉ hỏi các nút đang lệch
async fn diff(local: &[Vec<H>], peer: &Peer) -> anyhow::Result<Vec<usize>> { «compare»
    let (mut todo, mut out) = (vec![0usize], Vec::new());
    for lvl in (0..local.len()).rev() {
        if todo.is_empty() { break; }
        let remote = peer.hashes(lvl, &todo).await?; «compare»
        let mut next = Vec::new();
        for (j, &i) in todo.iter().enumerate() {
            if local[lvl][i] == remote[j] { continue; } // giống: bỏ cả nhánh con «prune»
            if lvl == 0 { out.push(i); } // bucket lệch: đồng bộ dải khoá này «fetch»
            else { next.extend([2 * i, 2 * i + 1]); }
        }
        todo = next;
    }
    Ok(out)
}
`,
  },
};

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const d = Number(inputs.depth ?? 4) === 3 ? 3 : 4;
  const sc: Scenario = (['one', 'cluster', 'scattered', 'many'] as const).includes(inputs.diff as Scenario)
    ? (inputs.diff as Scenario)
    : 'one';
  const L = 2 ** d;
  const R = N / L;
  const keys = SCENARIO_KEYS[sc];
  const leafOf = (key: number) => Math.floor((key - 1) / R);
  const byLeaf = new Map<number, number[]>();
  for (const k of keys) byLeaf.set(leafOf(k), [...(byLeaf.get(leafOf(k)) ?? []), k]);
  const diffLeaves = [...byLeaf.keys()].sort((a, b) => a - b);

  const leavesA = Array.from({ length: L }, (_, i) => fnv(`orders|b${i}|v1`));
  const leavesB = leavesA.map((h, i) => (byLeaf.has(i) ? fnv(`${h}|${byLeaf.get(i)!.join(',')}`) : h));
  const hA = buildLevels(leavesA);
  const hB = buildLevels(leavesB);
  const rangeOf = (i: number) => `${fmt(i * R + 1)}–${fmt((i + 1) * R)}`;

  const r = recorder<S>({
    d,
    hA,
    hB,
    builtA: 0,
    builtB: 0,
    status: {},
    lowest: null,
    path: [],
    showBuckets: false,
    msg: '',
    dir: 'none',
    hashes: 0,
    trips: 0,
    rowsCmp: 0,
    rowsFixed: 0,
    naive: false,
    note: '',
  });

  r.step({
    title: 'Sau migration: hai bảng 1 triệu dòng, lệch vài dòng',
    note: (
      <>
        <p>
          Đội vừa chuyển bảng <code>orders</code> từ DB cũ (A) sang cụm mới ở region khác (B). <code>count(*)</code> hai bên đều ra{' '}
          <b>1.000.000</b>, nhưng báo cáo doanh thu lệch nhau một chút. Tình huống thực tế: {SCENARIO_TEXT[sc]}.
        </p>
        <p>
          Đếm số dòng không phát hiện được dòng <i>khác giá trị</i>. Ta cần biết chính xác dòng nào lệch, mà không kéo cả bảng qua mạng
          giữa hai region.
        </p>
      </>
    ),
    log: log.app('A.count=1000000  B.count=1000000  revenue diff ≠ 0'),
  });

  r.step(
    {
      title: 'Cách ngây thơ: so từng dòng',
      note: (
        <>
          <p>
            Kéo mọi dòng của A sang B: 1.000.000 × ~{ROW_B} B ≈ <b>{fmtBytes(N * ROW_B)}</b> qua đường WAN giữa hai region, cộng thời gian
            quét và so. Gửi hash từng dòng thay vì dòng đầy đủ vẫn là {fmtBytes(N * ROWHASH_B)}.
          </p>
          <p>
            Tệ hơn: chi phí này phải trả <b>mỗi lần</b> đối soát, dù chỉ có vài dòng lệch. Ta muốn chi phí tỉ lệ với số chỗ lệch, không
            phải kích thước bảng.
          </p>
        </>
      ),
      log: log.warn(`naive: ${fmtBytes(N * ROW_B)} over WAN`),
    },
    (s) => {
      s.msg = `1.000.000 dòng ≈ ${fmtBytes(N * ROW_B)}`;
      s.dir = 'ab';
      s.naive = true;
    },
  );

  r.step(
    {
      title: `Chia bảng thành ${L} bucket theo dải khoá`,
      note: (
        <>
          <p>
            Chia dải <code>id</code> thành {L} bucket liên tiếp, mỗi bucket {fmt(R)} dòng: bucket 0 là id {rangeOf(0)}, bucket 1 là{' '}
            {rangeOf(1)}… Hai bên dùng <b>cùng ranh giới</b>, nên bucket i của A và bucket i của B chứa cùng tập khoá nếu dữ liệu khớp.
          </p>
          <p className="muted">
            Chia theo dải khoá (không theo số thứ tự dòng): một dòng bị thiếu ở B chỉ làm lệch bucket chứa nó, không đẩy lệch mọi bucket phía
            sau.
          </p>
        </>
      ),
      code: 'reconcile.sql:5-7,11-12',
    },
    (s) => {
      s.msg = '';
      s.dir = 'none';
      s.naive = false;
      s.showBuckets = true;
    },
  );

  r.step(
    {
      title: 'A tính hash cho từng bucket (lá)',
      note: (
        <>
          <p>
            Mỗi lá = <code>md5</code> của tất cả các dòng trong bucket, nối theo thứ tự <code>ORDER BY id</code>. Hai chi tiết quyết định đúng
            sai: <b>thứ tự ổn định</b> (không có ORDER BY, Postgres nối theo thứ tự quét bất kỳ) và <b>định dạng chuẩn hoá</b> (cùng múi giờ,
            cùng cách in NULL, cùng số chữ số thập phân).
          </p>
          <p>Việc này chạy tại chỗ trên A: đọc 1 triệu dòng từ đĩa, nhưng không gửi gì qua mạng.</p>
        </>
      ),
      code: 'reconcile.sql:2-3,8-9',
      log: log.os(`A: ${L} leaf hashes (${fmt(R)} rows each)`),
    },
    (s) => {
      s.builtA = 1;
    },
  );

  for (let k = 1; k <= d; k++) {
    const cnt = L / 2 ** k;
    r.step(
      {
        title: k === d ? 'A: tầng trên cùng là root' : `A: ghép từng cặp thành tầng ${k} (${cnt} nút)`,
        note:
          k === d ? (
            <p>
              Root = hash của hai nút tầng dưới. Một chuỗi {HASH_B * 2} ký tự hex đại diện cho cả 1 triệu dòng: chỉ cần một byte bất kỳ đổi,
              root đổi. Cây có {L} lá thì có {2 * L - 1} nút, rất nhỏ so với bảng.
            </p>
          ) : k === 1 ? (
            <p>
              Mỗi nút cha = hash(con trái ‖ con phải). Thứ tự ghép cố định (trái rồi phải), nếu không thì hai bên ra hash khác dù dữ liệu như
              nhau. Nút cha “tóm tắt” dải khoá của cả hai con: nút 0 ở tầng 1 đại diện cho id {rangeOf(0).split('–')[0]}–{fmt(2 * R)}.
            </p>
          ) : (
            <p>Tiếp tục ghép cặp. Mỗi tầng chỉ còn một nửa số nút: {L} lá cần {d} tầng để về một root.</p>
          ),
        code: k === 1 ? 'merkle:@build,@parent' : k === d ? 'merkle:@build' : 'merkle:@parent',
        log: log.os(`A: level ${k} → ${cnt} node${cnt > 1 ? 's' : ''}`),
      },
      (s) => {
        s.builtA = k + 1;
      },
    );
  }

  r.step(
    {
      title: 'B dựng cây y hệt, tại chỗ',
      note: (
        <p>
          B chạy cùng câu SQL với cùng <code>bucket_size</code>, cùng hàm hash. Hai việc chạy song song ở hai region. Đến đây{' '}
          <b>chưa có byte dữ liệu nào</b> đi qua mạng; mỗi bên chỉ giữ {2 * L - 1} hash trong bộ nhớ.
        </p>
      ),
      code: 'merkle:@leaf,@build',
      log: log.os(`B: ${2 * L - 1} hashes built`),
    },
    (s) => {
      s.builtB = d + 1;
    },
  );

  // So từ root xuống
  const st: Record<string, St> = {};
  let todo = [0];
  const rootSame = hA[d][0] === hB[d][0];
  r.step(
    {
      title: 'So root: khác nhau → có lệch ở đâu đó',
      note: (
        <>
          <p>
            A hỏi root của B: một round-trip, {HASH_B} byte. Root A = <code>{hA[d][0].slice(0, 6)}</code>, root B ={' '}
            <code>{hB[d][0].slice(0, 6)}</code>. {rootSame ? 'Giống nhau: hai bảng khớp, xong.' : 'Khác nhau: chắc chắn có ít nhất một dòng lệch.'}
          </p>
          <p className="muted">Ngày bình thường, root giống nhau và đối soát kết thúc sau đúng một lần so: chi phí O(1) qua mạng.</p>
        </>
      ),
      code: 'merkle:@compare',
      log: log.net(`A→B: root? ← ${hB[d][0].slice(0, 6)} (≠ ${hA[d][0].slice(0, 6)})`),
    },
    (s) => {
      st[`${d}-0`] = rootSame ? 'same' : 'diff';
      s.status = { ...st };
      s.lowest = d;
      s.hashes = 1;
      s.trips = 1;
      s.msg = `root B = ${hB[d][0].slice(0, 6)}`;
      s.dir = 'ba';
    },
  );

  for (let k = d - 1; k >= 0; k--) {
    const asked: number[] = [];
    for (const i of todo) if (st[`${k + 1}-${i}`] === 'diff') asked.push(2 * i, 2 * i + 1);
    const diffs = asked.filter((i) => hA[k][i] !== hB[k][i]);
    const sames = asked.length - diffs.length;
    todo = asked;
    r.step(
      {
        title:
          k === 0
            ? `Tầng lá: ${diffs.length} bucket lệch trong ${L}`
            : `Tầng ${k}: hỏi ${asked.length} hash, ${diffs.length} nút khác`,
        note: (
          <>
            <p>
              Chỉ hỏi con của những nút đang khác: {asked.length} hash ({asked.length * HASH_B} B) trong một round-trip.{' '}
              {sames > 0
                ? `${sames} nút giống nhau, nên toàn bộ nhánh con của chúng được bỏ qua: không bao giờ phải nhìn tới hàng trăm nghìn dòng bên dưới.`
                : 'Không nhánh nào bỏ qua được: mọi nút được hỏi đều khác.'}
            </p>
            {k === 0 && (
              <p>
                {sc === 'many'
                  ? `Lệch rải khắp nên gần như mọi bucket đều khác: Merkle không tiết kiệm được gì so với so toàn bộ. Khi lệch nhiều, sao chép lại cả bảng còn rẻ hơn.`
                  : `Bucket lệch: ${diffLeaves.map((i) => `b${i} (id ${rangeOf(i)})`).join(', ')}. Từ 1 triệu dòng, ta đã thu hẹp về ${fmt(diffLeaves.length * R)} dòng.`}
              </p>
            )}
          </>
        ),
        code: k === 0 ? 'merkle:@compare,@fetch' : 'merkle:@compare,@prune',
        log: log.net(`level ${k}: ${asked.length} hashes, ${diffs.length} differ`),
      },
      (s) => {
        for (const i of asked) st[`${k}-${i}`] = hA[k][i] === hB[k][i] ? 'same' : 'diff';
        s.status = { ...st };
        s.lowest = k;
        s.hashes += asked.length;
        s.trips += 1;
        s.msg = `${asked.length} hash tầng ${k}`;
        s.dir = 'ba';
      },
    );
  }

  r.step(
    {
      title: 'Trong bucket lệch: so hash từng dòng',
      note: (
        <>
          <p>
            Với mỗi bucket lệch, B gửi <code>(id, md5(dòng))</code> của {fmt(R)} dòng ({fmtBytes(R * ROWHASH_B)} mỗi bucket). A so và tìm ra
            đúng {keys.length === 1 ? 'id' : `${keys.length} id`} lệch
            {keys.length <= 5 ? `: ${keys.map(fmt).join(', ')}` : ''}.
          </p>
          <p className="muted">
            Đây là chỗ kích thước bucket quyết định: bucket {fmt(R)} dòng nghĩa là phải quét lại {fmt(R)} dòng chỉ để tìm 1. Cây sâu hơn (bucket
            nhỏ hơn) thì tầng này rẻ hơn, đổi lại nhiều hash hơn để lưu và so.
          </p>
        </>
      ),
      code: 'reconcile.sql:14-19',
      log: log.net(`${diffLeaves.length} bucket × ${fmt(R)} row hashes`),
    },
    (s) => {
      s.rowsCmp = diffLeaves.length * R;
      s.msg = `${fmt(diffLeaves.length * R)} hash dòng`;
      s.dir = 'ba';
    },
  );

  const pathFor = (leaf: number) => Array.from({ length: d + 1 }, (_, k) => `${k}-${leaf >> k}`);
  const fixPath = [...new Set(diffLeaves.flatMap(pathFor))];
  r.step(
    {
      title: `Sửa ${keys.length} dòng, tính lại đường lên root`,
      note: (
        <>
          <p>
            Gửi đúng {keys.length} dòng đúng từ A sang B ({fmtBytes(keys.length * ROW_B)}), ghi đè bằng upsert. B tính lại hash của các bucket
            đó và <b>chỉ các nút trên đường từ lá lên root</b>: {d + 1} hash mỗi bucket, không phải dựng lại cả cây.
          </p>
          <p>Root hai bên giờ giống nhau. Chạy lại đối soát là cách kiểm chứng việc sửa đã đúng.</p>
        </>
      ),
      code: 'merkle:@fetch,@parent',
      log: log.ok(`fixed ${keys.length} rows; root A = root B = ${hA[d][0].slice(0, 6)}`),
    },
    (s) => {
      s.rowsFixed = keys.length;
      s.hB = s.hA.map((lv) => [...lv]);
      for (const key of fixPath) s.status[key] = 'same';
      s.path = fixPath;
      s.msg = `${keys.length} dòng đúng`;
      s.dir = 'ab';
    },
  );

  const wKey = 777_001;
  const wLeaf = leafOf(wKey);
  r.step(
    {
      title: 'Có ghi mới: chỉ cập nhật d + 1 hash',
      note: (
        <>
          <p>
            Đơn #{fmt(wKey)} đổi trạng thái trên A. Nếu giữ cây trong bộ nhớ, chỉ cần tính lại lá b{wLeaf} rồi {d} nút cha trên đường lên root:
            O(log n). Nhưng hash lá là md5 của {fmt(R)} dòng, nên tính lại lá vẫn phải đọc cả bucket (trừ khi dùng hash cộng dồn như XOR/tổng
            của hash từng dòng).
          </p>
          <p className="muted">
            Cassandra chọn cách đơn giản: dựng cây mới mỗi lần chạy repair (validation compaction). Một số hệ (Riak AAE) giữ cây bền vững và
            cập nhật khi ghi.
          </p>
        </>
      ),
      code: 'merkle:@parent',
      log: log.app(`UPDATE orders SET status='shipped' WHERE id=${wKey}`),
    },
    (s) => {
      s.status = {};
      s.lowest = null;
      s.path = pathFor(wLeaf);
      s.msg = '';
      s.dir = 'none';
    },
  );

  r.step(
    {
      title: 'Bẫy 1: quên ORDER BY hoặc lệch định dạng → mọi bucket "khác"',
      note: (
        <>
          <p>
            B chạy <code>string_agg</code> không có <code>ORDER BY</code>, hoặc session ở múi giờ <code>Asia/Ho_Chi_Minh</code> trong khi A ở
            UTC: mọi lá đều khác dù dữ liệu y hệt. Đối soát báo 1 triệu dòng lệch, và nếu tự động “sửa” thì ghi đè cả bảng.
          </p>
          <p>
            Cũng vậy với: <code>numeric</code> in <code>10.5</code> bên này và <code>10.50</code> bên kia, <code>NULL</code> nối bằng{' '}
            <code>||</code> làm cả chuỗi thành NULL rồi bị <code>string_agg</code> bỏ qua (dòng biến mất khỏi hash), collation khác khi sắp
            theo khoá chuỗi.
          </p>
        </>
      ),
      code: 'reconcile.sql:2,8-9',
      log: log.warn(`${L}/${L} buckets differ: suspect serialization, not data`),
    },
    (s) => {
      s.path = [];
      s.hB = buildLevels(s.hA[0].map((h, i) => fnv(`${h}|shuffled|${i}`)));
      const all: Record<string, St> = {};
      for (let k = 0; k <= d; k++) for (let i = 0; i < L / 2 ** k; i++) all[`${k}-${i}`] = 'diff';
      s.status = all;
      s.lowest = 0;
      s.msg = 'mọi hash đều khác?!';
      s.dir = 'ba';
    },
  );

  const fLeaf = leafOf(988_120);
  r.step(
    {
      title: 'Bẫy 2: dữ liệu đang được ghi trong lúc so',
      note: (
        <>
          <p>
            Bảng đang chạy production: A vừa nhận đơn #{fmt(988_120)}, replication sang B chậm 300 ms. Bucket b{fLeaf} lệch “tạm thời”. Nếu
            sửa ngay, có thể ghi đè dữ liệu mới hơn bằng dữ liệu cũ.
          </p>
          <p>
            Cách làm: mỗi bên quét trong một snapshot (<code>REPEATABLE READ</code>), bỏ qua dòng có <code>updated_at</code> trong vài giây gần
            nhất, và <b>so lại</b> các bucket lệch sau một khoảng chờ; chỉ bucket lệch hai lần liên tiếp mới được sửa. Với replica cùng hệ,
            so ở cùng vị trí log (LSN) là chính xác nhất.
          </p>
        </>
      ),
      code: 'reconcile.sql:3,20',
      log: log.warn(`b${fLeaf} differs; recheck after replication lag`),
    },
    (s) => {
      s.hB = s.hA.map((lv) => [...lv]);
      const lv = s.hB[0].map((h, i) => (i === fLeaf ? fnv(`${h}|inflight`) : h));
      s.hB = buildLevels(lv);
      const stt: Record<string, St> = {};
      for (let k = 0; k <= d; k++)
        for (let i = 0; i < L / 2 ** k; i++) stt[`${k}-${i}`] = i === fLeaf >> k ? 'diff' : 'same';
      s.status = stt;
      s.lowest = 0;
      s.msg = `b${fLeaf}: ghi chưa kịp sang B`;
      s.dir = 'ab';
    },
  );

  const realDepth = 15;
  const realLeaves = 2 ** realDepth;
  const realR = Math.ceil(N / realLeaves);
  r.step(
    {
      title: 'Chọn kích thước bucket và hàm hash',
      note: (
        <>
          <p>
            Cây độ sâu {d} ở đây để dễ nhìn. Thực tế Cassandra dùng tới 2<sup>15</sup> = {fmt(realLeaves)} lá: với 1 triệu dòng, mỗi bucket
            ~{realR} dòng, cây ~{fmt(2 * realLeaves)} hash × 16 B ≈ {fmtBytes(2 * realLeaves * 16)}. Một dòng lệch chỉ tốn ~{2 * realDepth + 1}{' '}
            hash + {realR} hash dòng.
          </p>
          <p>
            Va chạm: md5 (128 bit) hai bucket khác nhau ra cùng hash với xác suất ~2<sup>−128</sup>, bỏ qua được với dữ liệu thường. Đừng dùng
            CRC32 hay hash 32 bit: với hàng chục nghìn bucket, va chạm là chuyện có thật. Nếu bên kia có thể cố tình làm giả, dùng SHA-256.
          </p>
        </>
      ),
      code: 'merkle:@leaf,@parent',
      log: log.app(`depth ${realDepth}: ${fmt(realLeaves)} leaves, ~${realR} rows/leaf`),
    },
    (s) => {
      s.hB = s.hA.map((lv) => [...lv]);
      s.status = {};
      s.lowest = null;
      s.msg = '';
      s.dir = 'none';
    },
  );

  const fin = { hashes: 0, rows: diffLeaves.length * R };
  {
    let t = [0];
    fin.hashes = 1;
    for (let k = d - 1; k >= 0; k--) {
      const asked: number[] = [];
      for (const i of t) if (hA[k + 1][i] !== hB[k + 1][i]) asked.push(2 * i, 2 * i + 1);
      fin.hashes += asked.length;
      t = asked;
    }
  }
  const finBytes = fin.hashes * HASH_B + fin.rows * ROWHASH_B + keys.length * ROW_B;
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Kịch bản này: {fin.hashes} hash qua {d + 1} round-trip, {fmt(fin.rows)} hash dòng, {keys.length} dòng sửa: tổng ~
          <b>{fmtBytes(finBytes)}</b> thay vì {fmtBytes(N * ROW_B)}. Chi phí cỡ O(k·log n) với k chỗ lệch, khi k nhỏ.
        </p>
        <p>
          Merkle tree dùng ở anti-entropy của Cassandra/Dynamo, Git (mỗi commit trỏ tới cây hash của thư mục), blockchain, đồng bộ file
          (rsync dùng ý tưởng gần giống). Thử đổi <b>Dòng lệch</b> sang “200 dòng rải khắp” và <b>Độ sâu</b> sang 3 để thấy khi nào cây hết lợi
          thế.
        </p>
      </>
    ),
    code: 'merkle:@compare,@prune,@fetch',
    log: log.ok(`total ≈ ${fmtBytes(finBytes)} vs naive ${fmtBytes(N * ROW_B)}`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TREE_X = 20;
const TREE_W = 920;
const ROOT_Y = 116;
const LEAF_Y = 398;
const NODE_H = 36;

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const d = s.d;
  const L = 2 ** d;
  const gap = (LEAF_Y - ROOT_Y) / d;
  const pos = (k: number, i: number) => {
    const cnt = L / 2 ** k;
    return { x: TREE_X + ((i + 0.5) * TREE_W) / cnt, y: ROOT_Y + (d - k) * gap };
  };
  const leafSlot = TREE_W / L;
  const nw = Math.min(100, leafSlot - 6);
  const chars = nw >= 80 ? 8 : 4;

  const nodes: { k: number; i: number }[] = [];
  for (let k = d; k >= 0; k--) for (let i = 0; i < L / 2 ** k; i++) nodes.push({ k, i });

  const toneOf = (k: number, i: number): { tone: Tone; dim: boolean } => {
    const key = `${k}-${i}`;
    if (s.path.includes(key)) return { tone: s.status[key] === 'same' ? 'ok' : 'app', dim: false };
    const st = s.status[key];
    if (st === 'diff') return { tone: 'danger', dim: false };
    if (st === 'same') return { tone: 'ok', dim: false };
    if (s.lowest !== null && k >= s.lowest) return { tone: 'muted', dim: true };
    return { tone: 'muted', dim: false };
  };
  const leafDiff = (i: number) => s.status[`0-${i}`] === 'diff';
  const bytes = bytesOf(s);

  return (
    <Stage label="Mô phỏng Merkle tree đối soát hai bảng">
      <Box x={20} y={8} w={250} h={64} title="A · DB nguồn" sub="orders: 1.000.000 dòng" tone="app" />
      <Box x={690} y={8} w={250} h={64} title="B · DB đích" sub="orders: 1.000.000 dòng" tone="net" />
      <Wire
        from={[274, 46]}
        to={[686, 46]}
        tone={s.naive ? 'danger' : s.dir === 'none' ? 'muted' : 'kernel'}
        dashed={s.dir === 'none'}
        active={s.dir !== 'none'}
        arrow={s.dir === 'ab' ? 'end' : s.dir === 'ba' ? 'start' : 'none'}
        label={s.msg || 'mạng WAN giữa hai region'}
      />

      {/* Cạnh */}
      {nodes
        .filter((n) => n.k > 0)
        .flatMap((n) =>
          [0, 1].map((c) => {
            const p = pos(n.k, n.i);
            const ch = pos(n.k - 1, 2 * n.i + c);
            const hot = s.status[`${n.k - 1}-${2 * n.i + c}`] === 'diff' && s.status[`${n.k}-${n.i}`] === 'diff';
            return (
              <line
                key={`e${n.k}-${n.i}-${c}`}
                x1={p.x}
                y1={p.y + NODE_H / 2}
                x2={ch.x}
                y2={ch.y - NODE_H / 2}
                className={`tone-${hot ? 'danger' : 'muted'}`}
                style={{ stroke: 'var(--tone)', strokeWidth: hot ? 2 : 1, opacity: hot ? 0.9 : 0.45 }}
              />
            );
          }),
        )}

      {/* Nút */}
      {nodes.map(({ k, i }) => {
        const p = pos(k, i);
        const { tone, dim } = toneOf(k, i);
        const a = k < s.builtA ? s.hA[k][i].slice(0, chars) : '····';
        const b = k < s.builtB ? s.hB[k][i].slice(0, chars) : '····';
        const show = s.showBuckets || s.builtA > 0;
        if (!show) return null;
        return (
          <g key={`n${k}-${i}`} className={`tone-${tone}`} opacity={dim ? 0.35 : 1} style={{ transition: 'opacity var(--dur)' }}>
            <rect
              x={p.x - nw / 2}
              y={p.y - NODE_H / 2}
              width={nw}
              height={NODE_H}
              rx={6}
              style={{
                fill: tone === 'muted' ? 'var(--bg)' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: s.path.includes(`${k}-${i}`) ? 2.6 : 1.4,
                transition: 'fill var(--dur), stroke var(--dur)',
              }}
            />
            <text x={p.x} y={p.y - 3} textAnchor="middle" fontSize={9.5} className="mono" style={{ fill: 'var(--c-app)' }}>
              {nw >= 80 ? `A ${a}` : a}
            </text>
            <text x={p.x} y={p.y + 12} textAnchor="middle" fontSize={9.5} className="mono" style={{ fill: 'var(--c-net)' }}>
              {nw >= 80 ? `B ${b}` : b}
            </text>
          </g>
        );
      })}

      {/* Nhãn bucket */}
      {s.showBuckets &&
        Array.from({ length: L }).map((_, i) => {
          const p = pos(0, i);
          return (
            <text
              key={`bl${i}`}
              x={p.x}
              y={LEAF_Y + NODE_H / 2 + 15}
              textAnchor="middle"
              fontSize={11}
              className="mono"
              style={{ fill: leafDiff(i) ? 'var(--c-danger)' : 'var(--muted)', fontWeight: leafDiff(i) ? 700 : 400 }}
            >
              {leafDiff(i) ? `b${i}✗` : `b${i}`}
            </text>
          );
        })}
      {s.showBuckets && (
        <Label x={20} y={ROOT_Y + 4} size={12} tone="muted">
          {`${L} bucket × ${fmt(N / L)} dòng`}
        </Label>
      )}
      {s.showBuckets && (
        <Label x={940} y={ROOT_Y + 4} size={12} anchor="end" tone="muted">
          dòng trên: A · dòng dưới: B
        </Label>
      )}

      <Html x={20} y={448} w={920} h={88}>
        <MiniTable
          title="Chi phí đối soát qua mạng"
          tone={s.naive ? 'danger' : 'kernel'}
          head={['hash đã trao đổi', 'round-trip', 'hash dòng', 'dòng sửa', 'byte qua mạng', 'so từng dòng']}
          rows={[
            [
              fmt(s.hashes),
              fmt(s.trips),
              fmt(s.rowsCmp),
              fmt(s.rowsFixed),
              s.naive ? fmtBytes(N * ROW_B) : fmtBytes(bytes),
              fmtBytes(N * ROW_B),
            ],
          ]}
        />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần Merkle tree?</h2>
      <p>
        Hai bản sao của cùng một dữ liệu sẽ lệch nhau: replica bỏ sót một ghi khi mạng chập chờn, job migration lỗi giữa chừng, một bên được
        sửa tay. Đếm số dòng không bắt được dòng <i>khác giá trị</i>. So từng dòng thì chi phí tỉ lệ với kích thước bảng, trả mỗi lần đối soát,
        dù chỉ lệch vài dòng. Merkle tree cho chi phí tỉ lệ với <b>số chỗ lệch</b> nhân log kích thước.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>Hai bên chia khoá thành cùng các dải (bucket), hash mọi dòng trong bucket theo thứ tự khoá: đó là lá.</li>
        <li>Ghép hash từng cặp lên trên cho tới root. Mỗi nút tóm tắt toàn bộ dải khoá bên dưới nó.</li>
        <li>So root. Giống: xong. Khác: hỏi hai con, chỉ đi xuống những nhánh khác hash.</li>
        <li>Ở lá lệch, so hash từng dòng (hoặc chuyển cả bucket) và sửa đúng những dòng đó.</li>
      </ol>
      <p>
        Với k chỗ lệch và L lá: khoảng 2·k·log₂L hash, log₂L round-trip, cộng k × (số dòng mỗi bucket) hash dòng. Lệch nhiều, rải khắp (k ≈ L)
        thì cây không còn lợi: sao chép lại cả bảng còn đơn giản hơn.
      </p>

      <h2>Chọn kích thước bucket</h2>
      <table>
        <thead>
          <tr>
            <th>Số lá (1 triệu dòng)</th>
            <th>Dòng / bucket</th>
            <th>Kích thước cây</th>
            <th>1 dòng lệch tốn</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>16 (độ sâu 4)</td>
            <td>62.500</td>
            <td>31 hash</td>
            <td>9 hash + 62.500 hash dòng (~1,5 MB)</td>
          </tr>
          <tr>
            <td>1.024 (độ sâu 10)</td>
            <td>~977</td>
            <td>~2.047 hash (32 KB)</td>
            <td>21 hash + 977 hash dòng (~23 KB)</td>
          </tr>
          <tr>
            <td>32.768 (độ sâu 15, mức của Cassandra)</td>
            <td>~31</td>
            <td>~65.535 hash (1 MB)</td>
            <td>31 hash + 31 hash dòng (&lt; 2 KB)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Cây sâu hơn: tìm chính xác hơn, nhưng tốn bộ nhớ và nhiều round-trip hơn (mỗi tầng một lần, nên gom nhiều tầng một lần hỏi khi độ trễ
        WAN cao). Bucket theo dải khoá liên tiếp giúp câu SQL quét theo index; Cassandra chia theo dải token (hash của partition key).
      </p>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>Thứ tự không ổn định</b>: <code>string_agg</code>/<code>array_agg</code> không có <code>ORDER BY</code>, hoặc duyệt
          <code> HashMap</code> khi hash. Hai bên ra hash khác dù dữ liệu y hệt.
        </li>
        <li>
          <b>Định dạng không chuẩn hoá</b>: múi giờ session, <code>numeric</code> 10.5 vs 10.50, float in ra khác nhau, encoding, collation.
          Migration giữa hai DB khác loại (MySQL → PostgreSQL) càng dễ dính: nên chuẩn hoá trong code ứng dụng.
        </li>
        <li>
          <b>NULL</b>: <code>a || NULL</code> ra NULL, và <code>string_agg</code> bỏ qua NULL, nên dòng đó biến mất khỏi hash. Dùng{' '}
          <code>row(...)::text</code> hoặc <code>coalesce</code>.
        </li>
        <li>
          <b>Bucket rỗng</b>: <code>GROUP BY</code> không trả bucket không có dòng. Bên thiếu cả bucket phải coi đó là hash của tập rỗng, không
          phải “không có gì để so”.
        </li>
        <li>
          <b>Ghi đang diễn ra</b>: so ở hai thời điểm khác nhau sẽ thấy lệch giả. Dùng snapshot, bỏ qua dòng vừa sửa, so lại trước khi sửa.
        </li>
        <li>
          <b>Hash quá ngắn</b>: CRC32/hash 32 bit với hàng chục nghìn bucket có va chạm thật. Dùng md5/xxHash128 cho dữ liệu thường, SHA-256
          khi có thể bị làm giả.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          <b>Cassandra / Dynamo</b>: <code>nodetool repair</code> dựng Merkle tree cho từng dải token trên mỗi replica, so và chỉ stream dải
          lệch. Đây là anti-entropy bổ sung cho read repair và <a href="#/lesson/quorum-replication">quorum</a>; hệ dùng{' '}
          <a href="#/lesson/gossip">gossip</a> để biết ai còn sống, Merkle để biết dữ liệu nào lệch.
        </li>
        <li>
          <b>Git</b>: mỗi file là blob hash, thư mục là tree hash của các con, commit trỏ tới tree gốc. <code>git fetch</code> chỉ tải các
          object chưa có. Xem <a href="#/lesson/git-basics">Git cơ bản</a>.
        </li>
        <li>
          <b>Đối soát sau migration</b>: chạy câu SQL hash theo dải trên cả hai DB, so, chỉ đào sâu dải lệch. Xem{' '}
          <a href="#/lesson/live-data-migration">Migration không downtime</a> và{' '}
          <a href="#/lesson/payment-reconciliation">đối soát thanh toán</a>.
        </li>
        <li>
          Hàm hash và va chạm: xem <a href="#/lesson/crypto-basics">Mật mã cơ bản</a> và <a href="#/lesson/hash-table">Hash table</a>.
        </li>
      </ul>

      <h2>Tự kiểm chứng</h2>
      <pre>
        <code>{`# hash theo dải trên cả hai DB rồi so bằng diff
psql "$SRC" -v bucket_size=62500 -At -f reconcile.sql > a.txt
psql "$DST" -v bucket_size=62500 -At -f reconcile.sql > b.txt
diff a.txt b.txt          # chỉ in những bucket lệch

# Git: mọi object được định danh bằng hash nội dung
git cat-file -p HEAD^{tree}
git rev-parse HEAD:src     # hash của cả thư mục src`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'merkle-tree',
  section: 'dsa',
  order: 809,
  level: 'Middle',
  title: 'Merkle tree & đồng bộ dữ liệu',
  short: 'So khác biệt bằng hash',
  summary:
    'Hai bản sao lệch nhau vài dòng trong hàng triệu dòng: so hash từng tầng để tìm đúng chỗ khác, dùng trong anti-entropy, Git và đối soát dữ liệu.',
  code: [
    { name: 'reconcile.sql', lang: 'sql', source: SQL, caption: 'Hash theo dải khoá trên PostgreSQL, chạy ở cả hai bên' },
    { name: 'merkle', lang: 'go', source: '', variants: MERKLE, caption: 'Dựng cây từ hash lá và đi xuống tìm bucket lệch' },
  ],
  inputs: [
    {
      key: 'diff',
      label: 'Dòng lệch',
      type: 'select',
      options: [
        { value: 'one', label: '1 dòng' },
        { value: 'cluster', label: '5 dòng dồn một chỗ' },
        { value: 'scattered', label: '5 dòng rải rác' },
        { value: 'many', label: '200 dòng rải khắp' },
      ],
    },
    {
      key: 'depth',
      label: 'Độ sâu cây (số bucket)',
      type: 'select',
      options: [
        { value: '3', label: '3 tầng: 8 bucket × 125.000 dòng' },
        { value: '4', label: '4 tầng: 16 bucket × 62.500 dòng' },
      ],
    },
  ],
  defaults: { diff: 'one', depth: '4' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Hash phía A / đường cập nhật' },
    { tone: 'net', label: 'Hash phía B' },
    { tone: 'danger', label: 'Khác hash' },
    { tone: 'ok', label: 'Giống hash' },
  ],
};

export default lesson;
