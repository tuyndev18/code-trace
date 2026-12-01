import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Html, Label, MiniTable, Mover, Pill, Stage, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Node {
  m: string;
  sc: number;
  h: number;
}
interface Tab {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
}
interface S {
  ns: Node[];
  /** Số tầng đang vẽ (1 = chỉ danh sách liên kết thường). */
  showLv: number;
  showSpan: boolean;
  cur: { m: string; lv: number } | null;
  /** Ô đã ghé: `${member}@${tầng}` (header là HEAD). */
  visited: string[];
  /** Liên kết đã đi theo trên đường xuống: `${from}@${tầng}`. */
  edges: string[];
  /** Liên kết tầng 0 đi khi lấy khoảng. */
  walk: string[];
  hit: string[];
  upd: string[];
  fresh: string | null;
  spanHl: string[];
  pending: { m: string; sc: number; h: number | null } | null;
  dict: boolean;
  cmd: string;
  out: string[];
  outTone: Tone;
  tab: Tab | null;
  cmp: number | null;
  base: number | null;
}

type Op = 'search' | 'insert' | 'rank' | 'range';

const NAMES = ['an', 'bao', 'chi', 'dung', 'giang', 'ha', 'khoa', 'lan', 'minh', 'nam', 'oanh', 'phuc', 'quan', 'son', 'tam', 'uyen'];
const SCORES = [12, 19, 23, 31, 38, 44, 50, 57, 63, 71, 78, 85, 90, 96, 104, 117];
/** Mô phỏng giới hạn 5 tầng cho vừa màn hình; Redis là 32. */
const MAXLV = 5;
const SEED = 1699;
const NEW_M = 'viet';

/** PRNG cố định theo seed (mulberry32): cùng một nút luôn ra cùng chuỗi tung xu. */
function mulberry(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Tung xu cho nút thứ i: h = 1 + số lần liên tiếp ra "ngửa" (u < p). */
function coins(i: number, p: number) {
  const r = mulberry(SEED * 7919 + i * 104729);
  const flips: number[] = [];
  let h = 1;
  for (;;) {
    if (h >= MAXLV) break;
    const u = r();
    flips.push(u);
    if (u < p) h++;
    else break;
  }
  return { h, flips };
}

const nf2 = (x: number) => x.toFixed(2).replace('.', ',');
const topOf = (ns: Node[]) => ns.reduce((a, b) => Math.max(a, b.h), 1);
const nameOf = (ns: Node[], i: number) => (i < 0 ? 'HEAD' : ns[i].m);
const label = (ns: Node[], i: number) => (i < 0 ? 'HEAD' : `${ns[i].m} (${ns[i].sc})`);
function next(ns: Node[], i: number, lv: number): number | null {
  for (let j = i + 1; j < ns.length; j++) if (ns[j].h > lv) return j;
  return null;
}

interface LvRec {
  lv: number;
  start: number;
  moves: number[];
  stop: number | null;
  add: number;
}
/** Đi xuống từ header ở tầng cao nhất. adv(j, x): có sang phải từ x tới j không. */
function descend(ns: Node[], adv: (j: number, x: number) => boolean, early?: (x: number) => boolean) {
  const recs: LvRec[] = [];
  let x = -1;
  for (let lv = topOf(ns) - 1; lv >= 0; lv--) {
    const rec: LvRec = { lv, start: x, moves: [], stop: null, add: 0 };
    for (;;) {
      const j = next(ns, x, lv);
      if (j === null) break;
      if (adv(j, x)) {
        rec.add += j - x;
        x = j;
        rec.moves.push(j);
      } else {
        rec.stop = j;
        break;
      }
    }
    recs.push(rec);
    if (early && early(x)) break;
  }
  return { recs, x };
}
const cmpCount = (recs: LvRec[]) => recs.reduce((a, r) => a + r.moves.length + (r.stop !== null ? 1 : 0), 0);

/* ---------------- Code ---------------- */

const SKIP_C = `// t_zset.c (Redis 7.x, rút gọn): skiplist bên trong sorted set
#define ZSKIPLIST_MAXLEVEL 32
#define ZSKIPLIST_P 0.25        /* xác suất lên thêm 1 tầng */

typedef struct zskiplistNode {
    sds ele; double score;            /* member và điểm */
    struct zskiplistNode *backward;   /* lùi 1 nút ở tầng 0 (ZREVRANGE) */
    struct { struct zskiplistNode *forward; unsigned long span; } level[];
} zskiplistNode;

int zslRandomLevel(void) {
    static const int threshold = ZSKIPLIST_P * RAND_MAX;
    int level = 1;
    while (random() < threshold) level += 1;     /* tung xu */
    return level < ZSKIPLIST_MAXLEVEL ? level : ZSKIPLIST_MAXLEVEL;
}

zskiplistNode *zslInsert(zskiplist *zsl, double score, sds ele) {
    x = zsl->header;
    for (i = zsl->level - 1; i >= 0; i--) {
        rank[i] = (i == zsl->level - 1) ? 0 : rank[i+1];
        while (x->level[i].forward &&
               (x->level[i].forward->score < score ||
                (x->level[i].forward->score == score &&
                 sdscmp(x->level[i].forward->ele, ele) < 0))) {
            rank[i] += x->level[i].span;     /* cộng số phần tử nhảy qua */
            x = x->level[i].forward;         /* sang phải */
        }
        update[i] = x;                       /* nút cuối cùng đứng trước ở tầng i */
    }
    level = zslRandomLevel();
    if (level > zsl->level) {                /* tầng mới: đi thẳng từ header */
        for (i = zsl->level; i < level; i++) {
            rank[i] = 0; update[i] = zsl->header;
            update[i]->level[i].span = zsl->length;
        }
        zsl->level = level;
    }
    x = zslCreateNode(level, score, ele);
    for (i = 0; i < level; i++) {
        x->level[i].forward = update[i]->level[i].forward;
        update[i]->level[i].forward = x;
        x->level[i].span = update[i]->level[i].span - (rank[0] - rank[i]);
        update[i]->level[i].span = (rank[0] - rank[i]) + 1;
    }
    for (i = level; i < zsl->level; i++)
        update[i]->level[i].span++;          /* nhảy qua thêm 1 phần tử */
    x->backward = (update[0] == zsl->header) ? NULL : update[0];
    zsl->length++;
    return x;
}
`;

const QUERY_C = `// t_zset.c (Redis 7.x, rút gọn): đọc theo hạng và theo khoảng điểm
/* ZRANK: cộng span trên đường đi xuống, trả hạng tính từ 1 */
unsigned long zslGetRank(zskiplist *zsl, double score, sds ele) {
    unsigned long rank = 0; zskiplistNode *x = zsl->header;
    for (int i = zsl->level - 1; i >= 0; i--) {
        while (x->level[i].forward &&
               (x->level[i].forward->score < score ||
                (x->level[i].forward->score == score &&
                 sdscmp(x->level[i].forward->ele, ele) <= 0))) {
            rank += x->level[i].span;
            x = x->level[i].forward;
        }
        if (x->ele && sdscmp(x->ele, ele) == 0) return rank;  /* tới nơi sớm */
    }
    return 0;
}
/* ZRANGE start stop: tìm phần tử thứ "rank" nhờ span, rồi đi tầng 0 */
zskiplistNode *zslGetElementByRank(zskiplist *zsl, unsigned long rank) {
    unsigned long traversed = 0; zskiplistNode *x = zsl->header;
    for (int i = zsl->level - 1; i >= 0; i--) {
        while (x->level[i].forward && traversed + x->level[i].span <= rank) {
            traversed += x->level[i].span;
            x = x->level[i].forward;
        }
        if (traversed == rank) return x;
    }
    return NULL;
}
/* ZRANGE min max BYSCORE: tìm nút đầu tiên >= min, rồi đi tầng 0 */
zskiplistNode *zslFirstInRange(zskiplist *zsl, zrangespec *range) {
    if (!zslIsInRange(zsl, range)) return NULL;  /* so nhanh với đầu và đuôi */
    zskiplistNode *x = zsl->header;
    for (int i = zsl->level - 1; i >= 0; i--)
        while (x->level[i].forward && x->level[i].forward->score < range->min)
            x = x->level[i].forward;
    x = x->level[0].forward;                    /* nút đầu tiên >= min */
    return (x && x->score <= range->max) ? x : NULL;
}
/* gọi tiếp: while (x && x->score <= max) { reply(x); x = x->level[0].forward; } */
`;

/** Số dòng (từ 1) của dòng đầu tiên chứa `needle` trong `src`. */
function ln(src: string, needle: string) {
  const i = src.split('\n').findIndex((l) => l.includes(needle));
  return i + 1;
}
const SK = (a: string, b?: string) => `skiplist.c:${ln(SKIP_C, a)}${b ? `-${ln(SKIP_C, b)}` : ''}`;
const QC = (a: string, b?: string) => `query.c:${ln(QUERY_C, a)}${b ? `-${ln(QUERY_C, b)}` : ''}`;

const APP: CodeFile['variants'] = {
  go: {
    file: 'leaderboard.go',
    source: `// leaderboard.go: sorted set "lb" (go-redis v9)
func addScore(ctx context.Context, user string, score float64) error { «zadd»
	return rdb.ZAdd(ctx, "lb", redis.Z{Score: score, Member: user}).Err() // O(log N) «zadd»
}
func scoreOf(ctx context.Context, user string) (float64, error) { «zscore»
	return rdb.ZScore(ctx, "lb", user).Result() // tra dict: O(1), không đi skiplist «zscore»
}
func rankOf(ctx context.Context, user string) (int64, error) { «zrank»
	return rdb.ZRank(ctx, "lb", user).Result() // cộng span: O(log N), đếm từ 0 «zrank»
}
func page(ctx context.Context, start, stop int64) ([]redis.Z, error) { «zrange»
	return rdb.ZRangeWithScores(ctx, "lb", start, stop).Result() // O(log N + M) «zrange»
}
func between(ctx context.Context, lo, hi string) ([]string, error) { «byscore»
	return rdb.ZRangeByScore(ctx, "lb", &redis.ZRangeBy{ «byscore»
		Min: lo, Max: hi, Count: 100, // tìm điểm đầu rồi đi tầng 0 «byscore»
	}).Result() «byscore»
}
`,
  },
  node: {
    file: 'leaderboard.ts',
    source: `// leaderboard.ts: sorted set "lb" (ioredis)
import Redis from "ioredis";
const redis = new Redis();

export const addScore = (user: string, score: number) => «zadd»
  redis.zadd("lb", score, user);                       // O(log N) «zadd»
export const scoreOf = (user: string) => «zscore»
  redis.zscore("lb", user);                            // tra dict: O(1) «zscore»
export const rankOf = (user: string) => «zrank»
  redis.zrank("lb", user);                             // cộng span: O(log N), đếm từ 0 «zrank»
export const page = (start: number, stop: number) => «zrange»
  redis.zrange("lb", start, stop, "WITHSCORES");       // O(log N + M) «zrange»
export const between = (lo: number, hi: number) => «byscore»
  redis.zrangebyscore("lb", lo, hi, "LIMIT", 0, 100);  // tìm điểm đầu rồi đi tầng 0 «byscore»
`,
  },
  java: {
    file: 'LeaderboardService.java',
    source: `// LeaderboardService.java: sorted set "lb" (Spring Data Redis)
@Service
public class LeaderboardService {
    private final ZSetOperations<String, String> z;
    public LeaderboardService(StringRedisTemplate redis) { this.z = redis.opsForZSet(); }

    public void addScore(String user, double score) { «zadd»
        z.add("lb", user, score);                              // O(log N) «zadd»
    }
    public Double scoreOf(String user) { return z.score("lb", user); } // tra dict: O(1) «zscore»
    public Long rankOf(String user) { return z.rank("lb", user); }     // cộng span, đếm từ 0 «zrank»
    public Set<TypedTuple<String>> page(long start, long stop) { «zrange»
        return z.rangeWithScores("lb", start, stop);           // O(log N + M) «zrange»
    }
    public Set<String> between(double lo, double hi) { «byscore»
        return z.rangeByScore("lb", lo, hi, 0, 100);           // LIMIT 0 100 «byscore»
    }
}
`,
  },
  csharp: {
    file: 'Leaderboard.cs',
    source: `// Leaderboard.cs: sorted set "lb" (StackExchange.Redis)
public class Leaderboard(IConnectionMultiplexer mux)
{
    private readonly IDatabase db = mux.GetDatabase();

    public Task<bool> AddScore(string user, double score) => «zadd»
        db.SortedSetAddAsync("lb", user, score);                    // O(log N) «zadd»
    public Task<double?> ScoreOf(string user) => «zscore»
        db.SortedSetScoreAsync("lb", user);                         // tra dict: O(1) «zscore»
    public Task<long?> RankOf(string user) => «zrank»
        db.SortedSetRankAsync("lb", user);                          // cộng span, đếm từ 0 «zrank»
    public Task<SortedSetEntry[]> Page(long start, long stop) => «zrange»
        db.SortedSetRangeByRankWithScoresAsync("lb", start, stop);  // O(log N + M) «zrange»
    public Task<RedisValue[]> Between(double lo, double hi) => «byscore»
        db.SortedSetRangeByScoreAsync("lb", lo, hi, take: 100);     // LIMIT 0 100 «byscore»
}
`,
  },
  rust: {
    file: 'leaderboard.rs',
    source: `// leaderboard.rs: sorted set "lb" (redis-rs + tokio)
use redis::{aio::MultiplexedConnection as Conn, AsyncCommands, RedisResult};

pub async fn add_score(r: &mut Conn, user: &str, score: f64) -> RedisResult<()> { «zadd»
    r.zadd("lb", user, score).await                       // O(log N) «zadd»
}
pub async fn score_of(r: &mut Conn, user: &str) -> RedisResult<Option<f64>> { «zscore»
    r.zscore("lb", user).await                            // tra dict: O(1) «zscore»
}
pub async fn rank_of(r: &mut Conn, user: &str) -> RedisResult<Option<i64>> { «zrank»
    r.zrank("lb", user).await                             // cộng span, đếm từ 0 «zrank»
}
pub async fn page(r: &mut Conn, start: isize, stop: isize) -> RedisResult<Vec<(String, f64)>> { «zrange»
    r.zrange_withscores("lb", start, stop).await          // O(log N + M) «zrange»
}
pub async fn between(r: &mut Conn, lo: f64, hi: f64) -> RedisResult<Vec<String>> { «byscore»
    r.zrangebyscore_limit("lb", lo, hi, 0, 100).await     // LIMIT 0 100 «byscore»
}
`,
  },
};

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const op = (['search', 'insert', 'rank', 'range'].includes(String(inputs.op)) ? String(inputs.op) : 'search') as Op;
  const p = String(inputs.p) === '0.25' ? 0.25 : 0.5;
  const n = Math.max(8, Math.min(16, Math.round(Number(inputs.n ?? 12)) || 12));
  const pTxt = p === 0.5 ? '0,5' : '0,25';
  const expPtr = 1 / (1 - p);

  const ns0: Node[] = NAMES.slice(0, n).map((m, i) => ({ m, sc: SCORES[i], h: coins(i, p).h }));
  const L = topOf(ns0);
  const sumH = ns0.reduce((a, b) => a + b.h, 0);

  const r = recorder<S>({
    ns: ns0,
    showLv: 1,
    showSpan: false,
    cur: null,
    visited: [],
    edges: [],
    walk: [],
    hit: [],
    upd: [],
    fresh: null,
    spanHl: [],
    pending: null,
    dict: false,
    cmd: `ZCARD lb → ${n}`,
    out: [`${n} người chơi, sắp theo điểm tăng dần`],
    outTone: 'app',
    tab: null,
    cmp: null,
    base: null,
  });
  const s = r.state;
  const reset = () => {
    s.cur = null;
    s.visited = [];
    s.edges = [];
    s.walk = [];
    s.hit = [];
    s.upd = [];
    s.spanHl = [];
    s.tab = null;
    s.cmp = null;
    s.base = null;
  };

  /* ---------- Phần chung: dựng skiplist ---------- */
  const far = ns0[n - 2];
  r.step({
    title: `${n} người chơi trong một danh sách liên kết đã sắp xếp`,
    note: (
      <>
        <p>
          Bảng xếp hạng cần ba việc: thêm/sửa điểm, hỏi "tôi hạng mấy", và lấy một đoạn theo hạng hoặc theo điểm. Thử cấu trúc đơn giản nhất:
          danh sách liên kết sắp theo điểm. Muốn tìm <b>{far.m}</b> ({far.sc} điểm) phải đi qua <b>{n - 1}</b> nút, vì mỗi nút chỉ biết nút
          ngay sau nó. Chèn cũng phải đi bộ như vậy để tìm chỗ: O(n).
        </p>
        <p>
          Mảng đã sắp xếp thì tìm nhị phân được trong O(log n), nhưng chèn vào giữa phải dời trung bình n/2 phần tử. Với 10 triệu người chơi,
          mỗi lần cập nhật điểm dời 5 triệu ô nhớ là không chấp nhận được. Ta cần cả hai: tìm nhanh <i>và</i> chèn chỉ sửa vài con trỏ.
        </p>
      </>
    ),
    code: SK('typedef struct zskiplistNode', '} zskiplistNode;'),
    log: log.app(`ZCARD lb → (integer) ${n}`),
  });

  const perLv = Array.from({ length: L }, (_, k) => ns0.filter((x) => x.h > k).length);
  r.step(
    {
      title: `Tung xu: mỗi nút lên thêm một tầng với xác suất p = ${pTxt}`,
      note: (
        <>
          <p>
            Khi tạo nút, Redis gọi <code>zslRandomLevel()</code>: bắt đầu từ 1 tầng, mỗi lần <code>random()</code> ra nhỏ hơn ngưỡng p thì
            thêm một tầng, ra lớn hơn thì dừng. Không cân bằng lại, không xoay cây: chiều cao chỉ phụ thuộc may rủi, không phụ thuộc dữ liệu.
          </p>
          <p>
            Kỳ vọng có n·p<sup>k</sup> nút cao hơn k tầng. Với n = {n}, p = {pTxt}: tầng 0 có {n} nút
            {perLv.slice(1).map((c, k) => (
              <span key={k}>
                , tầng {k + 1} có <b>{c}</b> (kỳ vọng {nf2(n * Math.pow(p, k + 1))})
              </span>
            ))}
            . Số nhỏ nên lệch kỳ vọng là bình thường; với hàng triệu nút thì gần như khớp.
          </p>
        </>
      ),
      code: SK('int zslRandomLevel', 'return level < ZSKIPLIST_MAXLEVEL'),
      log: log.os(`zslRandomLevel × ${n}: tầng cao nhất = ${L}`),
    },
    (st) => {
      st.showLv = MAXLV;
    },
  );

  r.step({
    title: 'Tầng trên là làn cao tốc, tầng 0 là đường đầy đủ',
    note: (
      <>
        <p>
          Tầng 0 vẫn là danh sách liên kết chứa <b>mọi</b> phần tử theo thứ tự. Mỗi tầng trên chứa khoảng p lần số nút tầng dưới, nên đi ở tầng
          trên mỗi bước nhảy qua trung bình 1/p nút. Đi từ tầng cao nhất xuống, mỗi tầng chỉ cần vài bước: tổng cộng O(log n).
        </p>
        <p>
          Cái giá là con trỏ: {n} nút đang có <b>{sumH}</b> con trỏ forward, trung bình <b>{nf2(sumH / n)}</b>/nút (kỳ vọng 1/(1−p) ={' '}
          {nf2(expPtr)}). Với p = 0,25 như Redis chỉ còn ~1,33 con trỏ/nút, ít hơn hẳn 2 con trỏ con của mỗi nút cây nhị phân.
        </p>
      </>
    ),
    code: SK('struct { struct zskiplistNode *forward'),
    log: log.os(`forward pointers = ${sumH} (${nf2(sumH / n)}/node)`),
  });

  r.step(
    {
      title: 'span: mỗi liên kết nhớ nó nhảy qua bao nhiêu phần tử',
      note: (
        <>
          <p>
            Số trong mỗi ô là <code>span</code> của liên kết đi ra từ ô đó: đi theo liên kết này thì hạng tăng thêm bấy nhiêu. Tầng 0 luôn là 1.
            Header có hạng 0, nút thứ k có hạng k, nên muốn biết hạng chỉ cần <b>cộng span</b> trên đường đi xuống, không phải đếm từng nút.
          </p>
          <p>
            Đây là điểm khác biệt của skiplist trong Redis so với bản sách giáo khoa: nhờ span, <code>ZRANK</code>, <code>ZRANGE 100 109</code>{' '}
            và <code>ZCOUNT</code> đều O(log n). Ô có dấu "·" là liên kết tới NULL (Redis vẫn lưu một số ở đó nhưng không dùng khi tính hạng).
          </p>
        </>
      ),
      code: SK('struct { struct zskiplistNode *forward'),
      log: log.os('level[i] = { forward, span }'),
    },
    (st) => {
      st.showSpan = true;
    },
  );

  r.step(
    {
      title: 'Sorted set = dict (member → điểm) + skiplist (theo thứ tự)',
      note: (
        <>
          <p>
            Redis giữ <b>hai</b> cấu trúc cho một sorted set lớn: hash table <code>dict</code> tra member → điểm trong O(1) (đó là{' '}
            <code>ZSCORE</code>, không đi skiplist), và skiplist sắp theo (điểm, member). Bằng điểm thì so member theo thứ tự byte, nên thứ tự
            luôn xác định. Hai cấu trúc dùng chung chuỗi member, không lưu hai bản.
          </p>
          <p>
            Set nhỏ (mặc định ≤ 128 phần tử và mỗi member ≤ 64 byte: <code>zset-max-listpack-entries/value</code>) được lưu dạng{' '}
            <b>listpack</b>: một khối byte liền nhau, quét tuần tự, tốn ít RAM hơn nhiều. {n} phần tử ở đây thật ra sẽ nằm trong listpack; mô
            phỏng coi như set đã vượt ngưỡng và <code>OBJECT ENCODING lb</code> trả <code>skiplist</code>.
          </p>
        </>
      ),
      code: 'app:@zscore',
      log: [log.app(`ZSCORE lb ${ns0[2].m} → "${ns0[2].sc}"   (dict, O(1))`), log.app('OBJECT ENCODING lb → "skiplist"')],
    },
    (st) => {
      st.dict = true;
      st.cmd = `ZSCORE lb ${ns0[2].m}`;
      st.out = [`"${ns0[2].sc}"  ← dict, O(1)`, 'OBJECT ENCODING lb → "skiplist"'];
    },
  );

  /* ---------- Phần riêng theo thao tác ---------- */
  const cellsOf = (ns: Node[], rec: LvRec) => [rec.start, ...rec.moves].map((i) => `${nameOf(ns, i)}@${rec.lv}`);
  const edgesOf = (ns: Node[], rec: LvRec) => [rec.start, ...rec.moves.slice(0, -1)].slice(0, rec.moves.length).map((i) => `${nameOf(ns, i)}@${rec.lv}`);
  const moveText = (ns: Node[], rec: LvRec, cond: (j: number) => string, stopText: (j: number) => string): ReactNode => (
    <>
      {rec.moves.map((j) => (
        <span key={j}>
          Kế tiếp là <b>{label(ns, j)}</b>: {cond(j)} → sang phải.{' '}
        </span>
      ))}
      {rec.stop !== null ? (
        <span>
          Kế tiếp là <b>{label(ns, rec.stop)}</b>: {stopText(rec.stop)} → {rec.lv > 0 ? `không sang, xuống tầng ${rec.lv - 1} (vẫn ở ${nameOf(ns, rec.moves.length ? rec.moves[rec.moves.length - 1] : rec.start)})` : 'dừng ở tầng 0'}.
        </span>
      ) : (
        <span>Kế tiếp là NULL (hết tầng) → {rec.lv > 0 ? `xuống tầng ${rec.lv - 1}` : 'dừng'}.</span>
      )}
    </>
  );
  const applyRec = (st: S, ns: Node[], rec: LvRec) => {
    st.visited.push(...cellsOf(ns, rec));
    st.edges.push(...edgesOf(ns, rec));
    const x = rec.moves.length ? rec.moves[rec.moves.length - 1] : rec.start;
    st.cur = { m: nameOf(ns, x), lv: rec.lv };
  };
  const pathRows = (ns: Node[], recs: LvRec[], stopTxt: (j: number | null) => string) =>
    recs.map((rc) => [`L${rc.lv}`, rc.moves.length ? rc.moves.map((j) => ns[j].m).join('→') : '—', stopTxt(rc.stop)]);

  let opCmp = 0;
  let opBase = 0;

  if (op === 'search') {
    const ti = Math.floor(n * 0.7);
    const t = ns0[ti].sc;
    const { recs, x } = descend(ns0, (j) => ns0[j].sc < t);
    const comps = cmpCount(recs) + 1;
    opCmp = comps;
    opBase = ti + 1;
    r.step(
      {
        title: `Tìm người có đúng ${t} điểm: bắt đầu ở header, tầng ${L - 1}`,
        note: (
          <>
            <p>
              Lệnh <code>ZRANGE lb {t} {t} BYSCORE</code> cần tìm nút có điểm {t}. Luôn bắt đầu từ <b>header</b> (nút giả, không chứa dữ
              liệu) ở tầng cao nhất đang dùng: tầng {L - 1}. Quy tắc chỉ có một: nút kế tiếp còn <b>nhỏ hơn</b> {t} thì sang phải, không thì
              xuống một tầng.
            </p>
            <p>Vì sao không bỏ sót? Khi xuống tầng, ta biết chắc mọi nút nằm giữa vị trí hiện tại và nút "quá đà" đều ở tầng dưới, sẽ được xét tiếp.</p>
          </>
        ),
        code: SK('x = zsl->header;'),
        log: log.app(`ZRANGE lb ${t} ${t} BYSCORE`),
      },
      (st) => {
        st.cur = { m: 'HEAD', lv: L - 1 };
        st.cmd = `ZRANGE lb ${t} ${t} BYSCORE`;
        st.out = ['…đang đi xuống skiplist'];
        st.tab = { title: `Đường đi tìm ${t}`, head: ['tầng', 'sang phải', 'dừng vì'], rows: [], hl: [] };
        st.cmp = 0;
      },
    );
    let acc = 0;
    recs.forEach((rc, k) => {
      acc += rc.moves.length + (rc.stop !== null ? 1 : 0);
      const c = acc;
      r.step(
        {
          title: `Tầng ${rc.lv}: ${rc.moves.length ? `sang phải ${rc.moves.length} lần` : 'không sang được'}${rc.lv > 0 ? ', rồi xuống' : ''}`,
          note: (
            <>
              <p>
                Đang đứng ở <b>{label(ns0, rc.start)}</b>. {moveText(ns0, rc, (j) => `${ns0[j].sc} < ${t}`, (j) => `${ns0[j].sc} ≥ ${t}`)}
              </p>
              {k === 0 && rc.moves.length > 0 && (
                <p className="muted">
                  Mỗi bước sang phải ở tầng này nhảy qua cả một đoạn: span của liên kết vừa đi là{' '}
                  {rc.moves.map((j, q) => (q === 0 ? j - rc.start : j - rc.moves[q - 1])).join(', ')} phần tử.
                </p>
              )}
              {rc.lv === 0 && <p className="muted">Đã tới tầng 0: nút kế tiếp chính là nút đầu tiên có điểm ≥ {t}.</p>}
            </>
          ),
          code: SK('while (x->level[i].forward &&', 'x = x->level[i].forward;'),
          log: log.os(`L${rc.lv}: ${rc.moves.length} bước phải, ${c} lần so sánh`),
        },
        (st) => {
          applyRec(st, ns0, rc);
          st.tab!.rows.push(pathRows(ns0, [rc], (j) => (j === null ? 'NULL' : `${ns0[j].sc} ≥ ${t}`))[0]);
          st.tab!.hl = [st.tab!.rows.length - 1];
          st.cmp = c;
        },
      );
    });
    const found = ns0[ti];
    r.step(
      {
        title: `Tìm thấy ${found.m}: ${comps} lần so sánh thay vì ${ti + 1}`,
        note: (
          <>
            <p>
              Dừng ở <b>{label(ns0, x)}</b> trên tầng 0; nút kế tiếp là <b>{found.m}</b> với đúng {t} điểm. Tổng cộng <b>{comps}</b> lần so
              sánh. Danh sách liên kết thường phải đi qua <b>{ti + 1}</b> nút từ đầu.
            </p>
            <p>
              Với {n} phần tử khác biệt còn nhỏ. Với 1 triệu phần tử, danh sách thường cần trung bình 500.000 bước; skiplist cần khoảng (1/p)·log
              <sub>1/p</sub>(n) ≈ 40 lần so sánh với cả p = 0,5 lẫn p = 0,25.
            </p>
          </>
        ),
        code: SK('update[i] = x;'),
        log: log.ok(`found ${found.m} score=${t} (${comps} cmp, list: ${ti + 1})`),
      },
      (st) => {
        st.hit = [found.m];
        st.cur = { m: found.m, lv: 0 };
        st.visited.push(`${found.m}@0`);
        st.edges.push(`${nameOf(ns0, x)}@0`);
        st.cmp = comps;
        st.base = ti + 1;
        st.out = [`1) "${found.m}"`, `${comps} lần so sánh · danh sách thường: ${ti + 1}`];
        st.outTone = 'ok';
      },
    );
    const miss = t + 2;
    const pm = descend(ns0, (j) => ns0[j].sc < miss);
    const after = next(ns0, pm.x, 0);
    r.step(
      {
        title: `Tìm điểm không có (${miss}): dừng ở nút đứng trước`,
        note: (
          <>
            <p>
              Tìm {miss} theo đúng quy tắc trên, ta dừng ở <b>{label(ns0, pm.x)}</b>: nút cuối cùng có điểm nhỏ hơn {miss}. Nút kế tiếp{' '}
              {after !== null ? (
                <>
                  là <b>{label(ns0, after)}</b>, lớn hơn {miss}
                </>
              ) : (
                'là NULL'
              )}
              , nên trả về rỗng sau {cmpCount(pm.recs) + 1} lần so sánh.
            </p>
            <p>
              Vị trí dừng ở mỗi tầng chính là mảng <code>update[]</code> mà lệnh chèn cần: nếu ZADD {miss} thì nút mới được nối ngay sau các nút
              này. Tìm kiếm, chèn, xoá, lấy khoảng đều dùng chung một vòng lặp đi xuống.
            </p>
          </>
        ),
        code: SK('update[i] = x;'),
        log: log.app(`ZRANGE lb ${miss} ${miss} BYSCORE → (empty array)`),
      },
      (st) => {
        reset();
        pm.recs.forEach((rc) => applyRec(st, ns0, rc));
        st.upd = pm.recs.map((rc) => `${nameOf(ns0, rc.moves.length ? rc.moves[rc.moves.length - 1] : rc.start)}@${rc.lv}`);
        st.cmd = `ZRANGE lb ${miss} ${miss} BYSCORE`;
        st.out = ['(empty array)', `dừng ở ${nameOf(ns0, pm.x)}: chỗ sẽ chèn ${miss}`];
        st.outTone = 'app';
        st.tab = { title: `Đường đi tìm ${miss}`, head: ['tầng', 'sang phải', 'dừng vì'], rows: pathRows(ns0, pm.recs, (j) => (j === null ? 'NULL' : `${ns0[j].sc} > ${miss}`)), hl: [] };
        st.cmp = cmpCount(pm.recs) + 1;
        st.base = pm.x + 2;
      },
    );
    r.step({
      title: 'Chi phí kỳ vọng: số tầng × số bước mỗi tầng',
      note: (
        <>
          <p>
            Có khoảng log<sub>1/p</sub>(n) tầng. Ở mỗi tầng, số bước sang phải trung bình chỉ khoảng 1/p (tính ngược từ đích: mỗi nút có xác
            suất p để "leo lên" thay vì đi sang). Nên chi phí kỳ vọng ≈ (1/p)·log<sub>1/p</sub>(n).
          </p>
          <p>
            p = 0,5: 2·log₂n. p = 0,25: 4·log₄n = 2·log₂n. <b>Bằng nhau về kỳ vọng</b>, nhưng p = 0,25 tốn ít con trỏ hơn (1,33 so với 2/nút)
            và dao động lớn hơn một chút. Đó là lý do Redis, LevelDB và Java đều chọn xác suất 1/4 hoặc gần đó.
          </p>
        </>
      ),
      code: SK('#define ZSKIPLIST_P'),
      log: log.os(`E[cmp] ≈ ${nf2((1 / p) * (Math.log(n) / Math.log(1 / p)))} với n=${n}, p=${pTxt}`),
    });
  } else if (op === 'insert') {
    const ii = Math.floor(n * 0.6);
    const sc = Math.round((ns0[ii - 1].sc + ns0[ii].sc) / 2);
    const { recs } = descend(ns0, (j) => ns0[j].sc < sc);
    const { h: hNew, flips } = coins(99, p);
    const upd: number[] = [];
    const rank: number[] = [];
    recs.forEach((rc) => {
      const x = rc.moves.length ? rc.moves[rc.moves.length - 1] : rc.start;
      upd[rc.lv] = x;
      rank[rc.lv] = x + 1;
    });
    for (let lv = L; lv < hNew; lv++) {
      upd[lv] = -1;
      rank[lv] = 0;
    }
    const pos = upd[0] + 1;
    opCmp = cmpCount(recs);
    opBase = pos + 1;

    r.step(
      {
        title: `ZADD lb ${sc} ${NEW_M}: dict chưa có ${NEW_M} → chèn mới`,
        note: (
          <>
            <p>
              Trước hết Redis tra <code>dict</code>: {NEW_M} chưa có, nên đây là phần tử mới (nếu đã có, Redis so điểm cũ/mới; xem bước cuối
              của phần này). Việc của skiplist: tìm chỗ đứng cho điểm {sc} và nhớ lại, ở <b>mỗi tầng</b>, nút cuối cùng đứng trước chỗ đó.
            </p>
            <p>
              Hai mảng phụ: <code>update[i]</code> là nút đứng trước ở tầng i (sẽ phải sửa con trỏ của nó), <code>rank[i]</code> là hạng của nút
              đó (để tính lại span). Lúc này chưa biết nút mới cao mấy tầng: Redis đi xuống trước, tung xu sau.
            </p>
          </>
        ),
        code: SK('zskiplistNode *zslInsert', 'rank[i] = (i == zsl->level - 1)'),
        log: log.app(`ZADD lb ${sc} ${NEW_M}`),
      },
      (st) => {
        st.pending = { m: NEW_M, sc, h: null };
        st.cur = { m: 'HEAD', lv: L - 1 };
        st.cmd = `ZADD lb ${sc} ${NEW_M}`;
        st.out = [`dict: "${NEW_M}" chưa có → zslInsert`];
        st.tab = { title: 'update[] và rank[]', head: ['tầng', 'update[i]', 'rank[i]'], rows: [], hl: [] };
        st.cmp = 0;
      },
    );
    let acc = 0;
    recs.forEach((rc) => {
      acc += rc.moves.length + (rc.stop !== null ? 1 : 0);
      const c = acc;
      const x = upd[rc.lv];
      r.step(
        {
          title: `Tầng ${rc.lv}: update[${rc.lv}] = ${nameOf(ns0, x)}, rank[${rc.lv}] = ${rank[rc.lv]}`,
          note: (
            <>
              <p>
                Từ <b>{label(ns0, rc.start)}</b>: {moveText(ns0, rc, (j) => `${ns0[j].sc} < ${sc}`, (j) => `${ns0[j].sc} > ${sc}`)}
              </p>
              <p className="muted">
                Mỗi lần sang phải, rank cộng thêm span của liên kết vừa đi: rank[{rc.lv}] = {rc.lv === L - 1 ? 0 : rank[rc.lv + 1]}
                {rc.add ? ` + ${rc.add}` : ''} = <b>{rank[rc.lv]}</b>. Ghi update[{rc.lv}] = {nameOf(ns0, x)}.
              </p>
            </>
          ),
          code: SK('rank[i] = (i == zsl->level - 1)', 'update[i] = x;'),
          log: log.os(`L${rc.lv}: update=${nameOf(ns0, x)} rank=${rank[rc.lv]}`),
        },
        (st) => {
          applyRec(st, ns0, rc);
          st.upd.push(`${nameOf(ns0, x)}@${rc.lv}`);
          st.tab!.rows.push([`L${rc.lv}`, nameOf(ns0, x), String(rank[rc.lv])]);
          st.tab!.hl = [st.tab!.rows.length - 1];
          st.cmp = c;
        },
      );
    });
    const flipTxt = flips.map((u) => `${nf2(u)} ${u < p ? '< p ✓' : '≥ p ✗'}`).join(' · ');
    r.step(
      {
        title: `Tung xu: nút mới cao ${hNew} tầng${hNew > L ? ` (cao hơn danh sách: thêm tầng mới)` : ''}`,
        note: (
          <>
            <p>
              <code>zslRandomLevel()</code> rút: {flipTxt || '(chạm trần tầng)'}. Kết quả: <b>{hNew}</b> tầng. Xác suất để cao ít nhất {hNew} tầng
              là p<sup>{hNew - 1}</sup> = {nf2(Math.pow(p, hNew - 1))}.
            </p>
            {hNew > L ? (
              <p>
                Danh sách đang cao {L} tầng, nút mới cao {hNew}. Ở các tầng {L}
                {hNew - 1 > L ? `…${hNew - 1}` : ''} chưa có ai, nên update[i] = header, rank[i] = 0, và span của header ở tầng đó tạm đặt bằng
                độ dài danh sách ({n}). Sau đó <code>zsl-&gt;level</code> = {hNew}.
              </p>
            ) : (
              <p>
                Danh sách đang cao {L} tầng, nút mới chỉ {hNew} tầng: nó được nối ở tầng 0…{hNew - 1}. Ở {L - hNew} tầng phía trên, liên kết cũ
                vẫn bắc ngang qua nó, chỉ cần tăng span thêm 1.
              </p>
            )}
          </>
        ),
        code: hNew > L ? SK('level = zslRandomLevel();', 'zsl->level = level;') : SK('level = zslRandomLevel();'),
        log: log.os(`zslRandomLevel() = ${hNew}${hNew > L ? ` > zsl->level=${L}` : ''}`),
      },
      (st) => {
        st.pending = { m: NEW_M, sc, h: hNew };
        st.cur = null;
        for (let lv = L; lv < hNew; lv++) {
          st.upd.push(`HEAD@${lv}`);
          st.tab!.rows.unshift([`L${lv}`, 'HEAD', '0']);
        }
        st.tab!.hl = [];
      },
    );
    const ns1 = [...ns0.slice(0, pos), { m: NEW_M, sc, h: hNew }, ...ns0.slice(pos)];
    const spanAt = (ns: Node[], i: number, lv: number) => {
      const j = next(ns, i, lv);
      return j === null ? null : j - i;
    };
    const topLv = hNew - 1;
    const u = upd[topLv];
    const oldSpan = (() => {
      const j = next(ns0, u, topLv);
      return j === null ? n - (u + 1) : j - u;
    })();
    const newU = rank[0] - rank[topLv] + 1;
    const newX = oldSpan - (rank[0] - rank[topLv]);
    r.step(
      {
        title: `Nối con trỏ ở ${hNew} tầng: chỉ sửa ${2 * hNew} con trỏ`,
        note: (
          <>
            <p>
              Ở mỗi tầng i &lt; {hNew}: nút mới trỏ tới nơi update[i] đang trỏ, rồi update[i] trỏ sang nút mới. Không dời phần tử nào, không cân
              bằng lại. Đây là lý do chèn vào skiplist rẻ và dễ làm đúng (và dễ làm lock-free) hơn cây đỏ đen.
            </p>
            <p>
              {NEW_M} đứng ở hạng <b>{pos + 1}</b> (rank[0] + 1 = {rank[0]} + 1). Các nút phía sau trượt sang phải trên hình, nhưng trong bộ
              nhớ chúng không hề bị di chuyển.
            </p>
          </>
        ),
        code: SK('x = zslCreateNode(level, score, ele);', 'update[i]->level[i].forward = x;'),
        log: log.os(`link ${NEW_M} at L0..L${hNew - 1}`),
      },
      (st) => {
        st.ns = ns1;
        st.pending = null;
        st.fresh = NEW_M;
        st.visited = [];
        st.edges = [];
        st.cur = { m: NEW_M, lv: 0 };
        st.out = [`nối ${NEW_M} ở ${hNew} tầng`, `sửa ${2 * hNew} con trỏ, không dời nút nào`];
        st.tab = {
          title: 'span mới sau khi nối',
          head: ['tầng', 'update[i]', 'rank[i]', 'span u | x'],
          rows: Array.from({ length: Math.max(L, hNew) }, (_, k) => Math.max(L, hNew) - 1 - k).map((lv) => {
            const ui = upd[lv];
            const su = spanAt(ns1, ui < 0 ? -1 : ui, lv);
            const sx = lv < hNew ? spanAt(ns1, pos, lv) : null;
            return [`L${lv}`, nameOf(ns0, ui), String(rank[lv]), `${su ?? '·'} | ${lv < hNew ? (sx ?? '·') : '—'}`];
          }),
          hl: [],
        };
      },
    );
    const aboveCells = Array.from({ length: Math.max(0, L - hNew) }, (_, k) => `${nameOf(ns0, upd[hNew + k])}@${hNew + k}`);
    const aboveNull = Array.from({ length: Math.max(0, L - hNew) }, (_, k) => next(ns0, upd[hNew + k], hNew + k) === null).some(Boolean);
    r.step(
      {
        title: 'Tính lại span bằng rank[]: không cần đếm lại',
        note: (
          <>
            <p>
              Ví dụ tầng {topLv}: update = <b>{nameOf(ns0, u)}</b>, span cũ = {oldSpan}, rank[0] − rank[{topLv}] = {rank[0]} − {rank[topLv]} ={' '}
              {rank[0] - rank[topLv]}. Nút mới nhận span = {oldSpan} − {rank[0] - rank[topLv]} = <b>{newX}</b>; {nameOf(ns0, u)} nhận span ={' '}
              {rank[0] - rank[topLv]} + 1 = <b>{newU}</b>. Tổng vẫn bằng span cũ + 1 vì có thêm đúng một phần tử.
            </p>
            {aboveCells.length > 0 ? (
              <p>
                Ở {aboveCells.length} tầng trên nút mới, liên kết bắc ngang qua nó giờ nhảy qua thêm một phần tử: <code>span++</code> (ô tô đỏ).
                {aboveNull ? ' Ô nào hiện "·" là liên kết tới NULL: Redis vẫn tăng con số lưu ở đó cho nhất quán, dù không dùng khi tính hạng.' : ''}
              </p>
            ) : (
              <p className="muted">Nút mới cao bằng hoặc hơn mọi tầng đang dùng, nên không có tầng nào phía trên cần span++.</p>
            )}
          </>
        ),
        code: aboveCells.length > 0 ? SK('x->level[i].span = update', 'update[i]->level[i].span++;') : SK('x->level[i].span = update', 'update[i]->level[i].span = (rank[0]'),
        log: log.os(`span: ${nameOf(ns0, u)}@L${topLv} ${oldSpan}→${newU}, ${NEW_M}@L${topLv}=${newX}`),
      },
      (st) => {
        st.spanHl = [
          ...Array.from({ length: hNew }, (_, lv) => `${nameOf(ns0, upd[lv])}@${lv}`),
          ...Array.from({ length: hNew }, (_, lv) => `${NEW_M}@${lv}`),
          ...aboveCells,
        ];
        st.cur = null;
      },
    );
    r.step(
      {
        title: `backward, length++, thêm vào dict: ZADD trả 1`,
        note: (
          <>
            <p>
              Con trỏ <code>backward</code> của {NEW_M} trỏ về {nameOf(ns0, upd[0])} (để <code>ZREVRANGE</code> đi ngược ở tầng 0),{' '}
              <code>length</code> = {n + 1}, rồi dict nhận {NEW_M} → {sc}. Tổng cộng {opCmp} lần so sánh và {2 * hNew} con trỏ được sửa.
            </p>
            <p>
              Nếu {NEW_M} đã có với điểm khác, Redis 7 gọi <code>zslUpdateScore</code>: nếu điểm mới vẫn nằm giữa hai nút hàng xóm thì sửa{' '}
              <b>tại chỗ</b>, không thì xoá nút cũ rồi chèn lại. Mỗi lần cộng điểm cho một game thủ là một lần O(log n) như vậy.
            </p>
          </>
        ),
        code: SK('x->backward =', 'zsl->length++;'),
        log: log.ok(`ZADD lb ${sc} ${NEW_M} → (integer) 1`),
      },
      (st) => {
        st.spanHl = [];
        st.hit = [NEW_M];
        st.cmp = opCmp;
        st.base = opBase;
        st.out = ['(integer) 1', `${NEW_M} đứng hạng ${pos + 1}/${n + 1} (ZRANK = ${pos})`];
        st.outTone = 'ok';
      },
    );
  } else if (op === 'rank') {
    const ri = Math.floor(n * 0.75);
    const me = ns0[ri];
    const { recs, x } = descend(
      ns0,
      (j) => ns0[j].sc < me.sc || (ns0[j].sc === me.sc && ns0[j].m <= me.m),
      (x) => x === ri,
    );
    const rank1 = x + 1;
    opCmp = cmpCount(recs);
    opBase = ri + 1;
    r.step(
      {
        title: `ZRANK lb ${me.m}: dict cho điểm ${me.sc}, rồi đi xuống cộng span`,
        note: (
          <>
            <p>
              ZRANK nhận <i>member</i>, không nhận điểm. Bước 1: tra dict được {me.m} → {me.sc} (O(1)). Bước 2: đi xuống skiplist như tìm kiếm,
              nhưng mỗi lần sang phải thì <b>cộng span</b> của liên kết vừa đi vào biến rank.
            </p>
            <p>
              Điều kiện sang phải là "điểm nhỏ hơn, hoặc bằng điểm và member ≤ {me.m}": dùng ≤ để có thể đứng <i>đúng</i> trên nút cần tìm. Và
              ngay khi đứng trên nó ở tầng nào thì trả kết quả luôn, không cần xuống tới tầng 0.
            </p>
          </>
        ),
        code: QC('unsigned long zslGetRank', 'unsigned long rank = 0;'),
        log: log.app(`ZRANK lb ${me.m}   (dict: ${me.m} → ${me.sc})`),
      },
      (st) => {
        st.cur = { m: 'HEAD', lv: L - 1 };
        st.cmd = `ZRANK lb ${me.m}`;
        st.out = [`dict: ${me.m} → ${me.sc}`, 'rank = 0'];
        st.tab = { title: 'Cộng span trên đường đi', head: ['tầng', 'sang phải', '+span', 'rank'], rows: [], hl: [] };
        st.cmp = 0;
      },
    );
    let acc = 0;
    let rk = 0;
    recs.forEach((rc, k) => {
      acc += rc.moves.length + (rc.stop !== null ? 1 : 0);
      rk += rc.add;
      const c = acc;
      const rNow = rk;
      const spans = rc.moves.map((j, q) => j - (q === 0 ? rc.start : rc.moves[q - 1]));
      const last = k === recs.length - 1;
      r.step(
        {
          title: `Tầng ${rc.lv}: rank = ${rNow}${last && x === ri ? ` (đứng trên ${me.m})` : ''}`,
          note: (
            <>
              <p>
                Từ <b>{label(ns0, rc.start)}</b>:{' '}
                {moveText(
                  ns0,
                  rc,
                  (j) => (ns0[j].sc < me.sc ? `${ns0[j].sc} < ${me.sc}` : `cùng điểm, ${ns0[j].m} ≤ ${me.m}`),
                  (j) => `${ns0[j].sc} > ${me.sc}`,
                )}
              </p>
              <p className="muted">
                {spans.length ? `rank += ${spans.join(' + ')} → ${rNow}.` : `rank giữ nguyên ${rNow}.`}{' '}
                {last && x === ri
                  ? `Đang đứng đúng trên ${me.m}: trả về luôn.`
                  : `Chưa đứng trên ${me.m}, xuống tầng ${rc.lv - 1}.`}
              </p>
            </>
          ),
          code: last && x === ri ? QC('if (x->ele && sdscmp(x->ele, ele) == 0)') : QC('while (x->level[i].forward &&', 'x = x->level[i].forward;'),
          log: log.os(`L${rc.lv}: +${rc.add} → rank=${rNow}`),
        },
        (st) => {
          applyRec(st, ns0, rc);
          st.tab!.rows.push([`L${rc.lv}`, rc.moves.length ? rc.moves.map((j) => ns0[j].m).join('→') : '—', spans.length ? spans.join('+') : '0', String(rNow)]);
          st.tab!.hl = [st.tab!.rows.length - 1];
          st.cmp = c;
          st.out = [`dict: ${me.m} → ${me.sc}`, `rank = ${rNow}`];
        },
      );
    });
    r.step(
      {
        title: `ZRANK = ${rank1 - 1}, ZREVRANK = ${n - rank1}`,
        note: (
          <>
            <p>
              zslGetRank trả hạng tính từ 1 = <b>{rank1}</b>; ZRANK trả số đếm từ 0 nên là <b>{rank1 - 1}</b>. Bảng xếp hạng thường dùng{' '}
              <code>ZREVRANK</code> (điểm cao đứng đầu) = length − rank = {n} − {rank1} = <b>{n - rank1}</b>, tức hạng hiển thị #{n - rank1 + 1}.
            </p>
            <p>
              Chỉ {opCmp} lần so sánh, không đếm từng người đứng trước. Nếu dùng SQL <code>COUNT(*) WHERE score &gt; …</code> thì phải đọc qua
              mọi người đứng trên, xem <a href="#/lesson/leaderboard">bài Bảng xếp hạng</a>.
            </p>
          </>
        ),
        code: 'app:@zrank',
        log: log.ok(`ZRANK lb ${me.m} → (integer) ${rank1 - 1}`),
      },
      (st) => {
        st.hit = [me.m];
        st.cur = { m: me.m, lv: recs[recs.length - 1].lv };
        st.out = [`(integer) ${rank1 - 1}`, `ZREVRANK → ${n - rank1}`];
        st.outTone = 'ok';
        st.base = ri + 1;
      },
    );
    const a = Math.max(1, Math.floor(n / 2) - 1);
    const b = a + 2;
    const target = a + 1; // hạng tính từ 1
    const g = descend(ns0, (j, xx) => xx + 1 + (j - xx) <= target, (xx) => xx + 1 === target);
    const gc = cmpCount(g.recs);
    const walkEdges = [ns0[a].m, ns0[a + 1].m].map((m) => `${m}@0`);
    r.step(
      {
        title: `ZRANGE lb ${a} ${b}: tới phần tử thứ ${target} nhờ span`,
        note: (
          <>
            <p>
              Chiều ngược lại: biết hạng, cần phần tử. ZRANGE đếm từ 0, nên chỉ số {a} là phần tử thứ {target}.{' '}
              <code>zslGetElementByRank({target})</code> đi xuống, sang phải khi <code>traversed + span ≤ {target}</code>, dừng ngay khi
              traversed = {target}: đó là <b>{ns0[a].m}</b>, sau {gc} lần so sánh.
            </p>
            <p className="muted">
              Không cần biết điểm của ai: chỉ dùng span. Đây là thứ cây nhị phân thường không làm được nếu không lưu thêm kích thước cây con.
            </p>
          </>
        ),
        code: QC('zskiplistNode *zslGetElementByRank', 'return NULL;'),
        log: log.os(`zslGetElementByRank(${target}) → ${ns0[a].m} (${gc} cmp)`),
      },
      (st) => {
        reset();
        g.recs.forEach((rc) => applyRec(st, ns0, rc));
        st.hit = [ns0[a].m];
        st.cmd = `ZRANGE lb ${a} ${b}`;
        st.out = [`phần tử thứ ${target}: ${ns0[a].m}`];
        st.outTone = 'app';
        st.tab = {
          title: `traversed tới ${target}`,
          head: ['tầng', 'sang phải', 'traversed'],
          rows: g.recs.map((rc) => [`L${rc.lv}`, rc.moves.length ? rc.moves.map((j) => ns0[j].m).join('→') : '—', String((rc.moves.length ? rc.moves[rc.moves.length - 1] : rc.start) + 1)]),
          hl: [g.recs.length - 1],
        };
        st.cmp = gc;
        st.base = a + 1;
      },
    );
    r.step(
      {
        title: `Đi tầng 0 thêm 2 bước: O(log n + M)`,
        note: (
          <>
            <p>
              Từ {ns0[a].m}, đi theo <code>level[0].forward</code> lấy {ns0[a + 1].m}, {ns0[b].m}. Tổng chi phí O(log n + M), M là số phần tử trả
              về. <code>ZREVRANGE</code> làm y hệt nhưng tính hạng từ cuối và đi bằng con trỏ <code>backward</code>.
            </p>
            <p>
              Hệ quả thực tế: trang 2.000 của bảng xếp hạng (<code>ZREVRANGE lb 100000 100049</code>) nhanh như trang đầu, khác hẳn{' '}
              <code>OFFSET 100000</code> của SQL phải đọc rồi bỏ 100.000 dòng (xem <a href="#/lesson/deep-pagination">phân trang sâu</a>).
            </p>
          </>
        ),
        code: 'app:@zrange',
        log: log.app(`ZRANGE lb ${a} ${b} → ${ns0[a].m}, ${ns0[a + 1].m}, ${ns0[b].m}`),
      },
      (st) => {
        st.walk = walkEdges;
        st.hit = [ns0[a].m, ns0[a + 1].m, ns0[b].m];
        st.cur = { m: ns0[b].m, lv: 0 };
        st.out = [`1) "${ns0[a].m}"  2) "${ns0[a + 1].m}"  3) "${ns0[b].m}"`, `${gc} lần so sánh + 2 bước tầng 0`];
        st.outTone = 'ok';
        st.cmp = gc + 2;
        st.base = b + 1;
      },
    );
    const lo = ns0[Math.floor(n * 0.3)].sc - 3;
    const hi = ns0[Math.floor(n * 0.6)].sc + 2;
    const fi = ns0.findIndex((q) => q.sc >= lo);
    let li = fi;
    while (li + 1 < n && ns0[li + 1].sc <= hi) li++;
    const d1 = descend(ns0, (j) => j <= fi, (xx) => xx === fi);
    const d2 = descend(ns0, (j) => j <= li, (xx) => xx === li);
    const zc = cmpCount(d1.recs) + cmpCount(d2.recs);
    r.step(
      {
        title: `ZCOUNT lb ${lo} ${hi} = ${li + 1} − ${fi + 1} + 1 = ${li - fi + 1}: không đi qua từng phần tử`,
        note: (
          <>
            <p>
              Đếm số người trong khoảng điểm [{lo}, {hi}]: Redis tìm nút đầu tiên trong khoảng ({ns0[fi].m}, hạng {fi + 1}) và nút cuối cùng (
              {ns0[li].m}, hạng {li + 1}), lấy hạng của cả hai bằng span, rồi trừ nhau. Hai lần đi xuống, {zc} lần so sánh, dù khoảng có {li - fi + 1} hay 6
              triệu phần tử.
            </p>
            <p className="muted">
              Vì vậy ZCOUNT là O(log n), còn ZRANGE … BYSCORE là O(log n + M). Muốn biết "có bao nhiêu" thì đừng lấy cả danh sách về rồi đếm.
            </p>
          </>
        ),
        code: QC('unsigned long zslGetRank', 'if (x->ele && sdscmp(x->ele, ele) == 0)'),
        log: log.ok(`ZCOUNT lb ${lo} ${hi} → (integer) ${li - fi + 1}`),
      },
      (st) => {
        reset();
        d1.recs.forEach((rc) => applyRec(st, ns0, rc));
        d2.recs.forEach((rc) => applyRec(st, ns0, rc));
        st.hit = [ns0[fi].m, ns0[li].m];
        st.cur = { m: ns0[li].m, lv: d2.recs[d2.recs.length - 1].lv };
        st.cmd = `ZCOUNT lb ${lo} ${hi}`;
        st.out = [`(integer) ${li - fi + 1}`, `hạng ${li + 1} − hạng ${fi + 1} + 1`];
        st.outTone = 'ok';
        st.cmp = zc;
        st.base = li + 2;
      },
    );
  } else {
    const lo = ns0[Math.floor(n * 0.3)].sc - 3;
    const hi = ns0[Math.floor(n * 0.6)].sc + 2;
    const { recs, x } = descend(ns0, (j) => ns0[j].sc < lo);
    const first = x + 1;
    const res = ns0.filter((q) => q.sc >= lo && q.sc <= hi);
    const comps = cmpCount(recs);
    opCmp = comps + res.length + 1;
    opBase = first + res.length + 1;
    r.step(
      {
        title: `ZRANGE lb ${lo} ${hi} BYSCORE: so nhanh với đầu và đuôi`,
        note: (
          <>
            <p>
              Lấy mọi người có điểm trong [{lo}, {hi}]. Trước khi đi xuống, <code>zslIsInRange</code> so khoảng với phần tử nhỏ nhất (
              {ns0[0].sc}, nút sau header ở tầng 0) và lớn nhất ({ns0[n - 1].sc}, con trỏ <code>tail</code>). Khoảng nằm ngoài hẳn thì trả rỗng
              ngay, O(1).
            </p>
            <p>Khoảng này có giao, nên đi xuống tìm nút đầu tiên có điểm ≥ {lo}: giống hệt tìm kiếm, sang phải khi điểm kế tiếp &lt; {lo}.</p>
          </>
        ),
        code: QC('zskiplistNode *zslFirstInRange', 'if (!zslIsInRange'),
        log: log.app(`ZRANGE lb ${lo} ${hi} BYSCORE`),
      },
      (st) => {
        st.cur = { m: 'HEAD', lv: L - 1 };
        st.cmd = `ZRANGE lb ${lo} ${hi} BYSCORE`;
        st.out = [`đầu ${ns0[0].sc} ≤ ${hi}, đuôi ${ns0[n - 1].sc} ≥ ${lo}: có giao`];
        st.tab = { title: `Tìm nút đầu tiên ≥ ${lo}`, head: ['tầng', 'sang phải', 'dừng vì'], rows: [], hl: [] };
        st.cmp = 0;
      },
    );
    let acc = 0;
    recs.forEach((rc) => {
      acc += rc.moves.length + (rc.stop !== null ? 1 : 0);
      const c = acc;
      r.step(
        {
          title: `Tầng ${rc.lv}: ${rc.moves.length ? `sang phải ${rc.moves.length} lần` : 'không sang được'}${rc.lv > 0 ? ', rồi xuống' : ''}`,
          note: (
            <p>
              Đang ở <b>{label(ns0, rc.start)}</b>. {moveText(ns0, rc, (j) => `${ns0[j].sc} < ${lo}`, (j) => `${ns0[j].sc} ≥ ${lo}`)}
            </p>
          ),
          code: QC('while (x->level[i].forward && x->level[i].forward->score < range'),
          log: log.os(`L${rc.lv}: ${rc.moves.length} bước phải`),
        },
        (st) => {
          applyRec(st, ns0, rc);
          st.tab!.rows.push(pathRows(ns0, [rc], (j) => (j === null ? 'NULL' : `${ns0[j].sc} ≥ ${lo}`))[0]);
          st.tab!.hl = [st.tab!.rows.length - 1];
          st.cmp = c;
        },
      );
    });
    r.step(
      {
        title: `Nút đầu tiên trong khoảng: ${ns0[first].m} (${ns0[first].sc})`,
        note: (
          <p>
            Dừng ở {label(ns0, x)}, bước thêm một nút ở tầng 0: <b>{label(ns0, first)}</b> là nút đầu tiên ≥ {lo}, và {ns0[first].sc} ≤ {hi} nên
            khoảng không rỗng. Tới đây mới tốn {comps + 1} lần so sánh, dù danh sách thường phải đi qua {first + 1} nút.
          </p>
        ),
        code: QC('x = x->level[0].forward;', 'return (x && x->score <= range->max)'),
        log: log.os(`first in range: ${ns0[first].m}`),
      },
      (st) => {
        st.visited.push(`${ns0[first].m}@0`);
        st.edges.push(`${nameOf(ns0, x)}@0`);
        st.cur = { m: ns0[first].m, lv: 0 };
        st.hit = [ns0[first].m];
        st.cmp = comps + 1;
      },
    );
    r.step(
      {
        title: `Đi tầng 0 tới khi điểm > ${hi}: ${res.length} phần tử`,
        note: (
          <>
            <p>
              Từ {ns0[first].m}, chỉ việc đi theo <code>level[0].forward</code> như danh sách liên kết, trả từng phần tử cho tới khi gặp điểm &gt;{' '}
              {hi}
              {first + res.length < n ? ` (${ns0[first + res.length].m}: ${ns0[first + res.length].sc})` : ' hoặc hết danh sách'}. Đây là lý do
              lấy khoảng trên skiplist "tự nhiên": tầng 0 đã có thứ tự sẵn, không phải duyệt cây trung thứ tự.
            </p>
            <p>
              Chi phí O(log n + M) với M = {res.length}. Muốn chỉ đếm thì <code>ZCOUNT lb {lo} {hi}</code> còn rẻ hơn: Redis tìm hạng của đầu và
              cuối khoảng bằng span rồi trừ nhau, O(log n), không đi qua M phần tử.
            </p>
          </>
        ),
        code: QC('gọi tiếp: while (x && x->score <= max)'),
        log: log.ok(`→ ${res.map((q) => q.m).join(', ')} (${res.length})`),
      },
      (st) => {
        st.walk = res.map((q) => `${q.m}@0`);
        st.hit = res.map((q) => q.m);
        const lastI = first + res.length - 1;
        st.cur = { m: ns0[lastI].m, lv: 0 };
        st.cmp = opCmp;
        st.base = opBase;
        st.out = [res.map((q, i) => `${i + 1}) "${q.m}"`).join(' '), `${res.length} phần tử, ${opCmp} lần so sánh`];
        st.outTone = 'ok';
      },
    );
    const off = Math.max(1, res.length - 2);
    r.step(
      {
        title: 'Bẫy production: LIMIT offset lớn',
        note: (
          <>
            <p>
              <code>ZRANGE lb {lo} {hi} BYSCORE LIMIT {off} 2</code> trông vô hại, nhưng Redis 7.0/7.2 tìm nút đầu tiên trong khoảng rồi{' '}
              <b>đi từng nút</b> ở tầng 0 để bỏ qua {off} phần tử. Tài liệu Redis ghi rõ: offset lớn có thể thành O(n). Trang 2.000 với 50
              phần tử/trang là 100.000 bước trên luồng chính duy nhất của Redis, chặn mọi client khác.
            </p>
            <p>
              Các bản mới hơn dùng span để nhảy tới phần tử thứ offset, nhưng cách bền vững là phân trang bằng con trỏ điểm: trang sau bắt đầu từ{' '}
              <code>(lastScore</code> (dấu ngoặc mở = không gồm), cùng ý tưởng keyset pagination trong SQL.
            </p>
          </>
        ),
        code: 'app:@byscore',
        log: log.warn(`LIMIT ${off} 2: bỏ qua ${off} nút ở tầng 0 trước khi trả`),
      },
      (st) => {
        st.walk = res.slice(0, off).map((q) => `${q.m}@0`);
        st.hit = res.slice(off, off + 2).map((q) => q.m);
        st.cur = null;
        st.cmd = `… BYSCORE LIMIT ${off} 2`;
        st.out = [`bỏ qua ${off} nút rồi mới trả 2`, 'offset 100.000 = 100.000 bước'];
        st.outTone = 'app';
      },
    );
  }

  /* ---------- Phần chung: đánh đổi, thực tế ---------- */
  const bytesNode = 24 + 16 * (sumH / n);
  r.step(
    {
      title: `p = ${pTxt}: ${nf2(sumH / n)} con trỏ/nút, ~${Math.round(bytesNode)} byte/nút`,
      note: (
        <>
          <p>
            Mỗi nút Redis gồm <code>ele</code> (8 byte), <code>score</code> (8), <code>backward</code> (8) và mỗi tầng một cặp{' '}
            <code>forward + span</code> (16 byte). Ở đây trung bình {nf2(sumH / n)} tầng/nút → khoảng <b>{Math.round(bytesNode)} byte</b>/nút,
            chưa kể chuỗi member và mục trong dict. Kỳ vọng: p = 0,5 → 56 byte, p = 0,25 → ~45 byte.
          </p>
          <p>
            Thực tế trên Redis, một ZSET 1 triệu phần tử với member ~10 ký tự tốn cỡ 100 MB (<code>MEMORY USAGE lb</code>): phần lớn là dict và
            chi phí cấp phát, phần skiplist nhỏ hơn. Đổi p ảnh hưởng bộ nhớ nhiều hơn tốc độ.
          </p>
        </>
      ),
      code: SK('#define ZSKIPLIST_MAXLEVEL', '#define ZSKIPLIST_P'),
      log: log.os(`node ≈ 24 + 16×${nf2(sumH / n)} = ${Math.round(bytesNode)} B`),
    },
    (st) => {
      reset();
      st.fresh = null;
      st.cmp = opCmp;
      st.base = opBase;
      st.cmd = 'MEMORY USAGE lb';
      st.out = [`skiplist ≈ ${Math.round(bytesNode)} B/nút + member + dict`];
      st.outTone = 'app';
    },
  );

  r.step({
    title: 'Vì sao Redis chọn skiplist chứ không phải cây cân bằng',
    note: (
      <>
        <p>
          Lý do antirez (tác giả Redis) nêu: (1) code ngắn, dễ đọc và dễ sửa, thêm span để tính hạng chỉ vài dòng; cây đỏ đen phải cập nhật kích
          thước cây con qua mỗi phép xoay; (2) lấy khoảng chỉ là đi tầng 0, có cả <code>backward</code> để đi ngược; (3) chỉnh bộ nhớ bằng p;
          (4) tốc độ thực tế ngang cây cân bằng vì dữ liệu đều nằm trong RAM.
        </p>
        <p>
          Cái giá: O(log n) chỉ là <b>kỳ vọng</b>, không phải bảo đảm cho từng thao tác, và con trỏ nhảy lung tung trong RAM nên kém thân thiện
          cache hơn B+ tree. Trên đĩa thì B+ tree thắng (xem <a href="#/lesson/btree">B+ tree</a>); trong RAM, đơn luồng như Redis thì skiplist
          đủ tốt và đơn giản hơn.
        </p>
      </>
    ),
    code: SK('typedef struct zskiplistNode', '} zskiplistNode;'),
    log: log.app('t_zset.c: zskiplist + dict, listpack khi nhỏ'),
  });

  const nsT = r.state.ns;
  const nT = nsT.length;
  const LT = topOf(nsT);
  r.step({
    title: '32 tầng đủ cho 2⁶⁴ phần tử; kẻ tấn công không chọn được chiều cao',
    note: (
      <>
        <p>
          Với p = 1/4, tầng cao nhất kỳ vọng ≈ log₄n: 10 triệu phần tử chỉ cần ~12 tầng, và phải tới cỡ 4<sup>32</sup> = 2<sup>64</sup> phần tử
          mới cần đủ 32 tầng. Mảng <code>level[]</code> của header được cấp sẵn 32 ô, mỗi nút thường chỉ cấp đúng số tầng nó có. Ở đây {nT} phần
          tử dùng {LT} tầng.
        </p>
        <p>
          O(log n) chỉ là kỳ vọng: về lý thuyết mọi nút có thể ra 1 tầng (thành danh sách liên kết). Nhưng xác suất lệch xa giảm theo hàm mũ, và
          khác với hash table (bị tấn công bằng các key cùng bucket), chiều cao do <code>random()</code> phía server quyết định, client không
          điều khiển được.
        </p>
      </>
    ),
    code: SK('#define ZSKIPLIST_MAXLEVEL'),
    log: log.os(`E[max level] ≈ log_{1/p}(n) = ${nf2(Math.log(nT) / Math.log(1 / p))}`),
  });

  let di = nsT.findIndex((q, i) => i >= 1 && q.h >= 2 && q.m !== NEW_M);
  if (di < 0) di = 1;
  const dn = nsT[di];
  const dd = descend(nsT, (j) => nsT[j].sc < dn.sc);
  const dUpd = dd.recs.map((rc) => ({ lv: rc.lv, x: rc.moves.length ? rc.moves[rc.moves.length - 1] : rc.start }));
  const direct = dUpd.filter((u) => u.lv < dn.h);
  const above = dUpd.filter((u) => u.lv >= dn.h);
  r.step(
    {
      title: `ZREM lb ${dn.m}: cùng vòng đi xuống, nối tắt ${dn.h} tầng`,
      note: (
        <>
          <p>
            Xoá dùng lại đúng vòng lặp đi xuống để có <code>update[]</code> (ô tím). Ở {dn.h} tầng mà update[i] trỏ thẳng vào {dn.m}: nối tắt
            update[i] sang nút sau {dn.m}, span của update[i] += span của {dn.m} − 1.
            {above.length > 0 ? ` Ở ${above.length} tầng phía trên, liên kết bắc ngang qua ${dn.m} chỉ cần span − 1.` : ''}
          </p>
          <p>
            Nếu tầng trên cùng trống sau khi xoá thì <code>zsl-&gt;level</code> giảm. Cuối cùng xoá khỏi dict và giải phóng nút: O(log n), không
            dời phần tử nào. Xoá 1 triệu phần tử cũ bằng <code>ZREMRANGEBYSCORE</code> trong một lệnh thì vẫn là 1 triệu lần như vậy trên luồng
            chính.
          </p>
        </>
      ),
      code: SK('while (x->level[i].forward &&', 'update[i] = x;'),
      log: log.app(`ZREM lb ${dn.m} → (integer) 1   (minh hoạ, không áp dụng vào hình)`),
    },
    (st) => {
      reset();
      st.upd = dUpd.map((u) => `${nameOf(nsT, u.x)}@${u.lv}`);
      st.spanHl = Array.from({ length: dn.h }, (_, lv) => `${dn.m}@${lv}`);
      st.cur = { m: dn.m, lv: 0 };
      st.cmd = `ZREM lb ${dn.m}`;
      st.out = [`update[]: ${dUpd.map((u) => nameOf(nsT, u.x)).join(', ')}`, `nối tắt ${direct.length} tầng, span−1 ở ${above.length} tầng`];
      st.outTone = 'app';
      st.cmp = cmpCount(dd.recs);
      st.base = di + 1;
    },
  );

  r.step({
    title: 'Ngoài Redis: Java ConcurrentSkipListMap và memtable của LSM',
    note: (
      <>
        <p>
          Chèn vào skiplist chỉ sửa vài con trỏ cục bộ, nên làm <b>lock-free</b> được: <code>ConcurrentSkipListMap</code> của Java nối nút vào
          tầng 0 bằng một lệnh CAS (đó là lúc phần tử "tồn tại"), rồi mới dựng các tầng chỉ mục phía trên; xoá thì đánh dấu trước, gỡ sau. Cây
          cân bằng thì xoay một lần đụng nhiều nút, rất khó làm không khoá (xem <a href="#/lesson/cas-lockfree">CAS & lock-free</a>).
        </p>
        <p>
          LevelDB và RocksDB dùng skiplist làm <b>memtable</b> mặc định (LevelDB: tối đa 12 tầng, nhánh 1/4): ghi đồng thời nhanh, và khi flush ra
          SSTable chỉ cần đi tầng 0 là có dữ liệu đã sắp xếp (xem <a href="#/lesson/lsm-tree">LSM-tree</a>).
        </p>
      </>
    ),
    code: SK('while (random() < threshold) level += 1;'),
    log: log.app('ConcurrentSkipListMap.put → CAS ở tầng 0'),
  }, (st) => {
    reset();
    st.cmd = 'OBJECT ENCODING lb';
    st.out = ['"skiplist"', 'Java: ConcurrentSkipListMap', 'RocksDB: SkipListFactory (memtable)'];
    st.outTone = 'app';
    st.cmp = opCmp;
    st.base = opBase;
  });

  r.step(
    {
      title: 'O(log n) trong Redis là micro giây; mạng mới là phần đắt',
      note: (
        <>
          <p>
            ZADD vào set 1 triệu phần tử: ~20 tầng, mỗi bước nhảy con trỏ tới một nút nằm rải rác trong RAM, thường là cache miss ~100 ns. Tổng cỡ{' '}
            <b>1–4 µs</b> CPU. Một vòng mạng trong cùng datacenter là <b>100–500 µs</b>. Thời gian ứng dụng đo được gần như toàn là mạng và
            hàng đợi, không phải skiplist.
          </p>
          <p>
            Nên khi nạp lại 1 triệu điểm, gửi lần lượt 1 triệu ZADD mất vài phút vì RTT; gom thành pipeline 1.000 lệnh/lần (hoặc ZADD nhiều cặp
            điểm–member một lúc) chỉ còn vài giây. Tối ưu p hay cấu trúc dữ liệu ở đây gần như vô nghĩa.
          </p>
        </>
      ),
      code: 'app:@zadd',
      log: [log.os('ZADD (1M members): ~2 µs in-server'), log.net('RTT client↔redis: ~300 µs')],
    },
    (st) => {
      reset();
      st.cmd = 'redis-benchmark -t zadd -P 100';
      st.out = ['pipeline 100: nhanh hơn hàng chục lần', 'so với 1 lệnh / 1 RTT'];
      st.outTone = 'app';
      st.cmp = opCmp;
      st.base = opBase;
    },
  );

  r.step({
    title: 'Sự cố thật: lệnh O(log n + M) với M quá lớn',
    note: (
      <>
        <p>
          Redis chạy lệnh trên một luồng. <code>ZRANGE lb 0 -1 WITHSCORES</code> trên set 5 triệu phần tử phải đi và tuần tự hoá 5 triệu nút:
          vài giây đứng hình cho <i>mọi</i> client, health check timeout, failover giả. Tương tự <code>ZREMRANGEBYSCORE</code> xoá hàng triệu
          phần tử, hay <code>DEL</code> một ZSET khổng lồ (giải phóng từng nút).
        </p>
        <p>
          Cách phòng: luôn giới hạn M (phân trang 100), duyệt hết bằng <code>ZSCAN</code>, xoá bằng <code>UNLINK</code> (giải phóng ở luồng
          nền), dọn dữ liệu cũ theo lô nhỏ. Bắt thủ phạm bằng <code>SLOWLOG GET</code> và <code>redis-cli --bigkeys</code>.
        </p>
      </>
    ),
    code: 'app:@zrange',
    log: log.warn('SLOWLOG: ZRANGE lb 0 -1 WITHSCORES  3120 ms'),
  });

  const opName: Record<Op, string> = {
    search: `tìm theo điểm`,
    insert: 'chèn',
    rank: 'lấy theo hạng',
    range: 'lấy khoảng điểm',
  };
  r.step({
    title: `Tổng kết: ${opName[op]} tốn ${opCmp} lần so sánh, danh sách thường ${opBase}`,
    note: (
      <>
        <p>
          Skiplist = danh sách liên kết sắp xếp + các tầng "cao tốc" ngẫu nhiên. Đi xuống từ tầng cao nhất cho tìm, chèn, xoá O(log n) kỳ vọng;
          span trên mỗi liên kết cho ZRANK/ZRANGE theo hạng O(log n); tầng 0 cho lấy khoảng O(log n + M). Redis ghép nó với dict để ZSCORE O(1).
        </p>
        {opCmp >= opBase * 0.75 && (
          <p className="muted">
            Với chỉ {n} phần tử, skiplist chưa thắng rõ ({opCmp} so với {opBase}): mỗi tầng tốn ít nhất một lần so sánh "quá đà". Lợi thế là ở
            n lớn: 1 triệu phần tử cần khoảng 40 lần so sánh, danh sách thường trung bình 500.000. Đó cũng là lý do Redis để set nhỏ ở dạng
            listpack quét tuần tự.
          </p>
        )}
        <p>
          Thử ở tab <b>Inputs</b>: đổi <b>thao tác</b> để xem chèn (update[], span), lấy theo hạng và lấy khoảng; đổi <b>p</b> sang 0,25 (giá trị
          Redis dùng) để thấy danh sách thấp hơn, ít con trỏ hơn; kéo <b>số phần tử</b> lên 16 để thấy số bước tăng chậm hơn nhiều so với danh sách
          thường.
        </p>
      </>
    ),
    code: 'app:@zadd',
    log: log.ok(`${opName[op]}: ${opCmp} cmp vs ${opBase} (linked list)`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const X0 = 100;
const XR = 936;
const HX = 38;
const HW = 44;
const CH = 24;
const lvY = (lv: number) => 262 - lv * 34;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const op = String(inputs.op ?? 'search');
  const p = String(inputs.p) === '0.25' ? 0.25 : 0.5;
  const ns = s.ns;
  const nBase = Math.max(8, Math.min(16, Math.round(Number(inputs.n ?? 12)) || 12));
  const cols = nBase + (op === 'insert' ? 1 : 0);
  const pitch = Math.min(60, (XR - X0) / cols);
  const cw = pitch - 14;
  const colX = (i: number) => (i < 0 ? HX : X0 + i * pitch);
  const colW = (i: number) => (i < 0 ? HW : cw);
  const shown = Math.min(s.showLv, MAXLV);
  // Bước đầu chỉ vẽ tầng 0 (danh sách liên kết thường): số đo cũng tính như vậy
  const L = shown === 1 ? 1 : topOf(ns);
  const idxOf = (m: string) => (m === 'HEAD' ? -1 : ns.findIndex((x) => x.m === m));
  const sumH = shown === 1 ? ns.length : ns.reduce((a, b) => a + b.h, 0);

  const cellTone = (key: string, m: string): Tone => {
    if (s.spanHl.includes(key)) return 'danger';
    if (s.upd.includes(key)) return 'dns';
    if (s.hit.includes(m)) return 'ok';
    if (s.visited.includes(key)) return 'kernel';
    if (m === s.fresh) return 'net';
    return m === 'HEAD' ? 'muted' : 'app';
  };

  const cells: ReactNode[] = [];
  const links: ReactNode[] = [];
  for (let i = -1; i < ns.length; i++) {
    const m = nameOf(ns, i);
    const h = i < 0 ? MAXLV : ns[i].h;
    for (let lv = 0; lv < Math.min(h, shown); lv++) {
      const key = `${m}@${lv}`;
      const y = lvY(lv);
      const j = next(ns, i, lv);
      const span = j === null ? null : j - i;
      const unused = i < 0 && lv >= L;
      const tone = cellTone(key, m);
      const strong = s.visited.includes(key) || s.upd.includes(key) || s.spanHl.includes(key);
      cells.push(
        <g key={key} className={`tone-${unused ? 'muted' : tone}`} opacity={unused ? 0.4 : 1}>
          <rect
            x={colX(i)}
            y={y - CH / 2}
            width={colW(i)}
            height={CH}
            rx={5}
            style={{
              fill: tone === 'ok' || tone === 'dns' ? 'var(--tone-bg)' : 'var(--tone-bg)',
              stroke: 'var(--tone)',
              strokeWidth: strong || m === s.fresh || s.hit.includes(m) ? 2.6 : 1.3,
              strokeDasharray: m === s.fresh && !strong ? '4 3' : undefined,
            }}
          />
          {s.showSpan && (
            <text
              x={colX(i) + colW(i) / 2}
              y={y + 4.5}
              textAnchor="middle"
              fontSize={12}
              fontWeight={s.spanHl.includes(key) ? 700 : 500}
              className="mono"
              style={{ fill: span === null ? 'var(--muted)' : s.spanHl.includes(key) ? 'var(--c-danger)' : 'var(--text)' }}
            >
              {span === null ? '·' : span}
            </text>
          )}
        </g>,
      );
      if (j !== null && !unused) {
        const ek = `${m}@${lv}`;
        const on = s.edges.includes(ek);
        const walk = lv === 0 && s.walk.includes(ek);
        const t: Tone = walk ? 'ok' : on ? 'kernel' : 'muted';
        links.push(
          <line
            key={`e-${ek}`}
            x1={colX(i) + colW(i) + 1}
            y1={y}
            x2={colX(j) - 3}
            y2={y}
            markerEnd={`url(#arrow-${t})`}
            className={`tone-${t}`}
            style={{ stroke: 'var(--tone)', strokeWidth: on || walk ? 2.6 : 1.2, opacity: on || walk ? 1 : 0.7 }}
          />,
        );
      }
    }
  }

  const cur = s.cur ? { i: idxOf(s.cur.m), lv: s.cur.lv } : null;
  const opLabel: Record<string, string> = { search: 'tìm theo điểm', insert: 'chèn (ZADD)', rank: 'lấy theo hạng', range: 'lấy khoảng điểm' };

  return (
    <Stage label="Mô phỏng skip list trong Redis sorted set">
      <Label x={20} y={30} size={18} weight={700}>
        Skiplist của ZSET "lb" · p = {p === 0.5 ? '0,5' : '0,25'} · {ns.length} phần tử
      </Label>
      <Pill x={940 - textWidth(opLabel[op] ?? op) - 14} y={14} text={opLabel[op] ?? op} tone="app" solid />
      {s.pending && (
        <g className="tone-net">
          <rect x={330} y={46} width={210} height={26} rx={8} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: '4 3', strokeWidth: 1.6 }} />
          <text x={435} y={64} textAnchor="middle" fontSize={13} className="mono">
            nút mới: {s.pending.m} · {s.pending.sc} · {s.pending.h ? `${s.pending.h} tầng` : '? tầng'}
          </text>
        </g>
      )}
      {s.dict && (
        <Label x={940} y={64} anchor="end" size={12} tone="dns" mono>
          + dict: member → điểm (O(1))
        </Label>
      )}

      {Array.from({ length: shown }).map((_, lv) => (
        <Label key={lv} x={14} y={lvY(lv) + 4} size={11} tone="muted" mono>
          {`L${lv}`}
        </Label>
      ))}
      {links}
      {cells}
      <Label x={HX + HW / 2} y={lvY(0) + 30} anchor="middle" size={11} tone="muted" mono>
        HEAD
      </Label>
      {ns.map((x, i) => (
        <Mover key={`lab-${x.m}`} x={colX(i) + cw / 2} y={0}>
          <text x={0} y={lvY(0) + 30} textAnchor="middle" fontSize={13} fontWeight={700} className="mono" style={{ fill: s.hit.includes(x.m) ? 'var(--c-ok)' : 'var(--text)' }}>
            {x.sc}
          </text>
          <text x={0} y={lvY(0) + 45} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {x.m}
          </text>
        </Mover>
      ))}
      {cur && (
        <Mover key="cur" x={colX(cur.i) + colW(cur.i) / 2} y={lvY(cur.lv)}>
          <g className="tone-danger">
            <rect x={-colW(cur.i) / 2 - 4} y={-CH / 2 - 4} width={colW(cur.i) + 8} height={CH + 8} rx={7} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.4 }} />
          </g>
        </Mover>
      )}

      <Html x={20} y={330} w={290} h={200}>
        <div className={`minitable tone-${s.outTone}`} style={{ padding: '6px 10px', height: '100%' }}>
          <div style={{ fontSize: 14, color: 'var(--muted)' }}>redis-cli</div>
          <div className="mono" style={{ fontSize: 12.5, fontWeight: 700, margin: '2px 0 6px', overflowWrap: 'anywhere' }}>
            &gt; {s.cmd}
          </div>
          {s.out.map((o, i) => (
            <div key={i} className="mono" style={{ fontSize: 12, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
              {o}
            </div>
          ))}
        </div>
      </Html>
      <Html x={325} y={330} w={320} h={200}>
        {s.tab ? (
          <MiniTable title={s.tab.title} head={s.tab.head} rows={s.tab.rows} highlight={s.tab.hl} tone="kernel" empty="(chưa đi)" />
        ) : (
          <div className="minitable tone-muted" style={{ padding: '8px 12px', fontSize: 13.5, height: '100%' }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Số nút theo tầng</div>
            {Array.from({ length: Math.min(L, shown) }).map((_, k) => {
              const c = ns.filter((x) => x.h > k).length;
              return (
                <div key={k} className="mono" style={{ fontSize: 12 }}>
                  L{k}: {c} nút <span style={{ color: 'var(--muted)' }}>(kỳ vọng {nf2(ns.length * Math.pow(p, k))})</span>
                </div>
              );
            })}
          </div>
        )}
      </Html>
      <Html x={660} y={330} w={280} h={200}>
        <div className="minitable tone-app" style={{ padding: '8px 12px', fontSize: 13.5, height: '100%' }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Số đo</div>
          <div>
            tầng cao nhất: <b className="mono">{L}</b> <span style={{ color: 'var(--muted)' }}>(Redis tối đa 32)</span>
          </div>
          <div>
            con trỏ forward: <b className="mono">{sumH}</b> = <b className="mono">{nf2(sumH / ns.length)}</b>/nút
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>kỳ vọng 1/(1−p) = {nf2(1 / (1 - p))}</div>
          <div style={{ marginTop: 6 }}>
            so sánh: <b className="mono">{s.cmp ?? '–'}</b>
            {s.base != null && (
              <span>
                {' '}
                · danh sách thường: <b className="mono">{s.base}</b>
              </span>
            )}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần skip list?</h2>
      <p>
        Bảng xếp hạng, hàng đợi theo thời điểm (delayed job), rate limit cửa sổ trượt đều cần một tập <b>có thứ tự</b> hỗ trợ cùng lúc: chèn/sửa
        nhanh, hỏi hạng, lấy một đoạn theo hạng hoặc theo điểm. Mảng sắp xếp chèn chậm O(n), danh sách liên kết tìm chậm O(n), hash table không
        có thứ tự. Cây cân bằng làm được hết nhưng phức tạp. Skip list đạt O(log n) kỳ vọng với code ngắn hơn nhiều, và là thứ nằm bên trong{' '}
        <code>ZSET</code> của Redis (xem cách dùng ở <a href="#/lesson/leaderboard">Bảng xếp hạng</a> và{' '}
        <a href="#/lesson/redis-data-structures">cấu trúc dữ liệu Redis</a>).
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Cấu trúc</b>: tầng 0 là danh sách liên kết chứa mọi phần tử theo (điểm, member). Mỗi nút có chiều cao ngẫu nhiên: lên thêm một tầng
          với xác suất p (Redis: p = 0,25, tối đa 32 tầng). Tầng k có khoảng n·p<sup>k</sup> nút.
        </li>
        <li>
          <b>Tìm</b>: bắt đầu ở header, tầng cao nhất. Nút kế tiếp nhỏ hơn đích thì sang phải, không thì xuống tầng. Kỳ vọng
          (1/p)·log<sub>1/p</sub>n lần so sánh.
        </li>
        <li>
          <b>Chèn</b>: đi xuống như tìm, ghi <code>update[i]</code> (nút đứng trước ở tầng i) và <code>rank[i]</code>; tung xu chọn chiều cao; nối
          con trỏ ở các tầng ≤ chiều cao; tính lại span từ rank[]. Không xoay, không cân bằng lại.
        </li>
        <li>
          <b>span</b>: số phần tử mà một liên kết nhảy qua. Cộng span trên đường đi ra hạng (ZRANK); đi theo span tới hạng cho trước ra phần tử
          (ZRANGE theo chỉ số). ZCOUNT = hiệu hai hạng, O(log n).
        </li>
        <li>
          <b>Lấy khoảng</b>: tìm nút đầu tiên ≥ min rồi đi tầng 0 tới khi vượt max: O(log n + M). Con trỏ <code>backward</code> cho chiều ngược
          (ZREVRANGE).
        </li>
        <li>
          <b>Hai cấu trúc</b>: Redis giữ thêm dict member → điểm, nên ZSCORE O(1) và ZADD biết ngay member đã có hay chưa. Set nhỏ (≤ 128 phần tử,
          member ≤ 64 byte) dùng listpack: một mảng byte liền, quét tuần tự.
        </li>
      </ul>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th>Cấu trúc</th>
            <th>Tìm / chèn</th>
            <th>Hạng thứ k</th>
            <th>Lấy khoảng</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mảng sắp xếp</td>
            <td>O(log n) / O(n)</td>
            <td>O(1)</td>
            <td>O(log n + M)</td>
            <td>Tốt khi gần như chỉ đọc</td>
          </tr>
          <tr>
            <td>Skip list (Redis)</td>
            <td>O(log n) kỳ vọng</td>
            <td>O(log n) nhờ span</td>
            <td>O(log n + M)</td>
            <td>Code ngắn, chỉnh bộ nhớ qua p, dễ làm lock-free</td>
          </tr>
          <tr>
            <td>Cây đỏ đen / AVL</td>
            <td>O(log n) bảo đảm</td>
            <td>Cần thêm kích thước cây con</td>
            <td>O(log n + M)</td>
            <td>Xoay cây phức tạp, khó làm không khoá</td>
          </tr>
          <tr>
            <td>B+ tree</td>
            <td>O(log n), ít lần đọc đĩa</td>
            <td>Thường không hỗ trợ trực tiếp</td>
            <td>Rất tốt (lá nối nhau)</td>
            <td>Sinh ra cho đĩa/trang 8 KB (<a href="#/lesson/btree">B+ tree</a>)</td>
          </tr>
          <tr>
            <td>Heap</td>
            <td>Lấy min O(1), chèn O(log n)</td>
            <td>Không</td>
            <td>Không</td>
            <td>Chỉ cần top-k thì đủ (<a href="#/lesson/heap-topk">Heap & top-k</a>)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Chọn p: số con trỏ/nút = 1/(1−p) (2 với p = 0,5; 1,33 với p = 0,25), còn số so sánh kỳ vọng gần như bằng nhau. Nên p nhỏ tiết kiệm bộ
        nhớ mà hầu như không chậm hơn; p quá nhỏ (1/16) thì mỗi tầng phải đi ngang nhiều bước.
      </p>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          "ZSCORE đi skiplist nên O(log n)": sai, ZSCORE tra dict, O(1). ZRANK mới O(log n).
        </li>
        <li>
          "Skip list luôn O(log n)": chỉ là kỳ vọng. Xác suất lệch xa rất nhỏ với n lớn, nhưng không phải bảo đảm cứng như cây đỏ đen.
        </li>
        <li>
          Dùng <code>ZRANGE … LIMIT offset count</code> hoặc <code>ZRANGE key 0 -1</code> trên set lớn: M hoặc offset khổng lồ chặn luồng chính
          Redis. Phân trang bằng điểm, duyệt bằng ZSCAN.
        </li>
        <li>
          Quên rằng điểm bằng nhau được xếp theo member (thứ tự byte): "a10" đứng trước "a9". Muốn "ai đạt trước đứng trên" phải ghép thời gian vào
          điểm.
        </li>
        <li>
          Điểm là <code>double</code>: số nguyên lớn hơn 2<sup>53</sup> mất chính xác. ID kiểu snowflake 64 bit không dùng làm điểm được.
        </li>
        <li>
          Nghĩ set nhỏ cũng là skiplist: dưới ngưỡng listpack, mọi thao tác là quét tuần tự (vẫn nhanh vì nhỏ). Tăng ngưỡng quá cao làm ZADD thành
          O(n) trên khối byte lớn.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`redis-cli OBJECT ENCODING lb            # listpack hay skiplist
redis-cli CONFIG GET zset-max-listpack-*  # 128 phần tử, 64 byte
redis-cli MEMORY USAGE lb                 # byte thực tế của key
redis-cli --bigkeys                       # tìm ZSET khổng lồ
redis-cli SLOWLOG GET 10                  # lệnh ZRANGE/ZREMRANGE chậm
redis-cli DEBUG RELOAD                    # (chỉ máy dev) nạp lại, thử đổi encoding`}</code>
      </pre>
      <ul>
        <li>
          Java: <code>ConcurrentSkipListMap</code>/<code>ConcurrentSkipListSet</code> là map có thứ tự, an toàn đa luồng, không khoá;{' '}
          <code>subMap</code>, <code>headMap</code> chính là lấy khoảng. Xem thêm <a href="#/lesson/cas-lockfree">CAS & lock-free</a>.
        </li>
        <li>
          LevelDB, RocksDB: memtable mặc định là skiplist (<code>memtable_factory = SkipListFactory</code>), cho ghi đồng thời với{' '}
          <code>allow_concurrent_memtable_write</code>. Xem <a href="#/lesson/lsm-tree">LSM-tree</a>.
        </li>
        <li>
          Tự đo: chèn 1 triệu phần tử vào ZSET bằng pipeline, so <code>ZRANK</code> ở đầu và cuối bảng (gần như bằng nhau), rồi đo{' '}
          <code>ZRANGE … BYSCORE LIMIT 900000 10</code> bằng <code>SLOWLOG</code>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'skip-list',
  section: 'dsa',
  order: 805,
  level: 'Middle',
  title: 'Skip list: bên trong Redis sorted set',
  short: 'Skip list',
  summary:
    'Danh sách nhiều tầng với chiều cao ngẫu nhiên cho tìm, chèn, lấy khoảng theo hạng đều O(log n): vì sao Redis ZSET chọn skip list thay vì cây cân bằng.',
  code: [
    { name: 'app', lang: 'go', source: '', variants: APP, caption: 'Code ứng dụng: sorted set qua client Redis' },
    { name: 'skiplist.c', lang: 'c', source: SKIP_C, caption: 'Redis làm gì bên trong: cấu trúc nút, tung xu, chèn' },
    { name: 'query.c', lang: 'c', source: QUERY_C, caption: 'Redis đọc theo hạng (span) và theo khoảng điểm' },
  ],
  inputs: [
    {
      key: 'op',
      label: 'Thao tác',
      type: 'select',
      options: [
        { value: 'search', label: 'Tìm theo điểm' },
        { value: 'insert', label: 'Chèn (ZADD): update[] và span' },
        { value: 'rank', label: 'Lấy theo hạng (ZRANK, ZRANGE)' },
        { value: 'range', label: 'Lấy khoảng điểm (BYSCORE)' },
      ],
    },
    {
      key: 'p',
      label: 'Xác suất lên tầng p',
      type: 'select',
      options: [
        { value: '0.5', label: 'p = 0,5 (sách giáo khoa)' },
        { value: '0.25', label: 'p = 0,25 (Redis, LevelDB)' },
      ],
    },
    { key: 'n', label: 'Số phần tử', type: 'range', min: 8, max: 16, step: 2 },
  ],
  defaults: { op: 'search', p: '0.5', n: 12 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Nút skiplist (số trong ô = span)' },
    { tone: 'kernel', label: 'Đường đi xuống' },
    { tone: 'dns', label: 'update[]: nút đứng trước' },
    { tone: 'ok', label: 'Kết quả' },
    { tone: 'danger', label: 'Vị trí hiện tại / span đổi' },
  ],
};

export default lesson;
