import type { CSSProperties } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Mover, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Lane = 'main' | 'feat';
/** remote: commit chỉ có trên origin (máy bạn chưa fetch); lost: bị force push xoá khỏi nhánh trên origin. */
type CSt = 'ok' | 'remote' | 'lost';

interface Commit {
  id: string;
  label: string;
  hash: string;
  msg: string;
  col: number;
  lane: Lane;
  parents: string[];
  tone: Tone;
  st: CSt;
}
interface Ptr {
  name: string;
  at: string;
  remote?: boolean;
}
interface Line {
  t: string;
  tone?: Tone;
}
interface Card {
  title: string;
  tone: Tone;
  lines: Line[];
}
interface Chip {
  f: string;
  tone: Tone;
}
interface Areas {
  wt: Chip[];
  idx: Chip[];
  repo: string[];
}
interface S {
  commits: Commit[];
  ptrs: Ptr[];
  /** Tên nhánh HEAD đang trỏ tới, hoặc '@<id commit>' khi HEAD tách rời (detached, lúc đang rebase). */
  head: string;
  hl: string[];
  base: string | null;
  areas: Areas | null;
  side: Card | null;
  file: Card | null;
  term: Card;
}

const MAIN = 'main';
const FEAT = 'feature/discount';
const ORIGIN = 'origin/feature/discount';

const SH = `# git-flow.sh: một tính năng đi từ commit đầu tiên tới main
git init -b main shop-api && cd shop-api
echo ".env" >> .gitignore                   # secret không bao giờ vào repo
git status && git diff                      # đã đổi gì?
git add .gitignore pricing.go               # chụp file vào staging (index)
git commit -m "init"
git add health.go && git commit -m "add /health"
git cat-file -p HEAD                        # xem bên trong một commit
git switch -c feature/discount              # nhánh mới = con trỏ mới
git commit -am "discount: tính giảm giá"
git add pricing_test.go && git commit -m "discount: test"
git push -u origin feature/discount         # rồi mở Pull Request
git switch main && git pull                 # lấy commit mới của đồng đội
# Cách 1: merge
git merge-base main feature/discount        # tổ tiên chung gần nhất
git merge feature/discount                  # fast-forward hoặc merge commit
# Cách 2: rebase rồi fast-forward
git switch feature/discount && git rebase main
git push --force-with-lease                 # hash đã đổi, phải ép
git switch main && git merge --ff-only feature/discount
# Khi có conflict
git status                                  # both modified: pricing.go
git add pricing.go && git merge --continue  # rebase: git rebase --continue
# Ghi đè lịch sử người khác, và cách cứu
git push --force                            # ✗ ghi đè mù
git reflog                                  # nhật ký HEAD trên máy mình
git cherry-pick c07e9d3
git log --graph --oneline --all
git push origin main
`;

const FILE = 'git-flow.sh';
function at(...needles: string[]): string {
  const lines = SH.split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${FILE}`);
    return i + 1;
  });
  return `${FILE}:${nums.join(',')}`;
}

const L = (t: string, tone?: Tone): Line => ({ t, tone });
const cmd = (c: string): Line => L(`$ ${c}`, 'app');

/* ---- nội dung pricing.go ở các phiên bản ---- */
const P_HEAD = ['package pricing', '', 'func Price(p Product, qty int) int64 {', '    total := p.Price * int64(qty)'];
const pricing = (ret: Line, title: string, tone: Tone = 'muted'): Card => ({
  title,
  tone,
  lines: [...P_HEAD.map((t) => L(t)), ret, L('}')],
});
const RET_BASE = L('    return total');
const RET_FEAT = L('    return applyCoupon(total, p.Coupon)', 'dns');
const RET_MAIN = L('    return roundTo1000(total)', 'app');
const RET_BOTH = L('    return roundTo1000(applyCoupon(total, p.Coupon))', 'ok');

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const mode = inputs.integrate === 'rebase' ? 'rebase' : 'merge';
  const moved = inputs.mainMoved !== false;
  const conflictOn = inputs.conflict === true;
  const conflict = moved && conflictOn;
  const shared = inputs.shared === true;

  const r = recorder<S>({
    commits: [],
    ptrs: [],
    head: MAIN,
    hl: [],
    base: null,
    areas: null,
    side: null,
    file: null,
    term: { title: 'Terminal', tone: 'muted', lines: [] },
  });
  const s = r.state;

  const mk = (id: string, label: string, hash: string, msg: string, col: number, lane: Lane, parents: string[], tone: Tone, st: CSt = 'ok'): Commit => ({
    id,
    label,
    hash,
    msg,
    col,
    lane,
    parents,
    tone,
    st,
  });
  const ptr = (name: string, id: string, remote = false) => {
    const p = s.ptrs.find((x) => x.name === name);
    if (p) p.at = id;
    else s.ptrs.push({ name, at: id, remote });
  };
  const term = (lines: Line[]) => {
    s.term = { title: 'Terminal', tone: 'muted', lines };
  };
  const cm = (id: string) => s.commits.find((c) => c.id === id)!;

  const m3Msg = conflict ? 'pricing: làm tròn giá' : 'health: trả version';
  const tipFeatOld = shared && !(mode === 'rebase' && moved) ? 'L1' : 'F2';

  /* ---------- 1. Repo mới ---------- */
  r.step(
    {
      title: 'Repo mới: ba vùng của Git',
      note: (
        <>
          <p>
            Bạn bắt đầu dự án <code>shop-api</code>. <code>git init</code> tạo thư mục ẩn <code>.git</code>: đó chính là repository, nơi
            chứa mọi phiên bản. File bạn đang sửa nằm ở <b>working tree</b>. Giữa hai vùng này có <b>staging area</b> (còn gọi là index):
            bản chụp những gì sẽ vào commit kế tiếp.
          </p>
          <p>
            Việc đầu tiên nên làm: thêm <code>.env</code> vào <code>.gitignore</code>. File đó chứa <code>DATABASE_URL</code>, API key. Một khi
            secret đã được commit và push, nó nằm trong lịch sử mãi mãi: xoá ở commit sau không cứu được, phải <b>đổi (rotate) secret</b>{' '}
            ngay.
          </p>
        </>
      ),
      code: at('git init -b main', 'echo ".env"'),
      log: log.os('Initialized empty Git repository in /home/minh/shop-api/.git/'),
    },
    (st) => {
      st.areas = {
        wt: [
          { f: 'pricing.go', tone: 'app' },
          { f: '.gitignore', tone: 'app' },
          { f: '.env', tone: 'muted' },
        ],
        idx: [],
        repo: [],
      };
      st.file = { title: 'Working tree: .gitignore', tone: 'muted', lines: [L('.env'), L('*.log'), L('/bin/')] };
      term([
        cmd('git init -b main shop-api && cd shop-api'),
        L('Initialized empty Git repository in'),
        L('  /home/minh/shop-api/.git/'),
        cmd('echo ".env" >> .gitignore'),
      ]);
    },
  );

  r.step(
    {
      title: 'git status: Git thấy gì?',
      note: (
        <>
          <p>
            <code>git status</code> so sánh ba vùng với nhau. Lúc này chưa có commit nào, hai file đều <b>untracked</b>: Git thấy chúng nhưng
            chưa theo dõi. <code>.env</code> không xuất hiện vì đã bị ignore.
          </p>
          <p>
            Thói quen tốt: chạy <code>git status</code> và <code>git diff</code> trước mỗi lần commit. Đó là lúc bắt được file lạ (secret,
            file build 200 MB, <code>node_modules</code>) trước khi nó vào lịch sử.
          </p>
        </>
      ),
      code: at('git status && git diff'),
      log: log.app('git status: 2 untracked files'),
    },
    () =>
      term([
        cmd('git status'),
        L('On branch main'),
        L('No commits yet'),
        L('Untracked files:'),
        L('        .gitignore', 'danger'),
        L('        pricing.go', 'danger'),
      ]),
  );

  r.step(
    {
      title: 'git add: chụp file vào staging',
      note: (
        <>
          <p>
            <code>git add</code> không "đánh dấu" file, nó <b>chụp nội dung</b> file ở đúng lúc đó vào staging. Git băm nội dung bằng SHA-1
            và cất vào <code>.git/objects</code> thành một <b>blob</b>.
          </p>
          <p>
            Hệ quả hay làm người mới bối rối: sửa <code>pricing.go</code> sau khi đã <code>add</code> thì commit vẫn lấy bản cũ trong staging.{' '}
            <code>git diff</code> cho thấy khác biệt working tree ↔ staging, <code>git diff --staged</code> cho thấy staging ↔ commit trước.
          </p>
        </>
      ),
      code: at('git add .gitignore pricing.go'),
      log: log.app('staged: .gitignore, pricing.go'),
    },
    (st) => {
      st.areas!.idx = [
        { f: 'pricing.go', tone: 'kernel' },
        { f: '.gitignore', tone: 'kernel' },
      ];
      st.file = pricing(RET_BASE, 'Working tree: pricing.go');
      term([
        cmd('git add .gitignore pricing.go'),
        cmd('git status'),
        L('Changes to be committed:'),
        L('        new file:   .gitignore', 'ok'),
        L('        new file:   pricing.go', 'ok'),
      ]);
    },
  );

  r.step(
    {
      title: 'git commit: commit đầu tiên C1',
      note: (
        <>
          <p>
            Commit là <b>ảnh chụp toàn bộ cây thư mục</b> (không phải một bản diff) kèm tác giả, thời gian, lời nhắn. Định danh của nó là hash
            SHA-1 dài 40 ký tự hex, tính từ chính nội dung đó; ta thường chỉ cần 7 ký tự đầu: <code>a1f3c9e</code>.
          </p>
          <p>
            Git tạo nhánh <code>main</code> trỏ vào C1, và <b>HEAD</b> trỏ vào <code>main</code>. HEAD nghĩa là "bạn đang đứng ở đây": commit
            kế tiếp sẽ làm nhánh mà HEAD trỏ tới tiến lên.
          </p>
        </>
      ),
      code: at('git commit -m "init"'),
      log: log.ok('[main (root-commit) a1f3c9e] init'),
    },
    (st) => {
      st.commits.push(mk('C1', 'C1', 'a1f3c9e', 'init', 0, 'main', [], 'app'));
      ptr(MAIN, 'C1');
      st.areas!.repo = ['a1f3c9e init'];
      st.hl = ['C1'];
      term([
        cmd('git commit -m "init"'),
        L('[main (root-commit) a1f3c9e] init'),
        L(' 2 files changed, 9 insertions(+)'),
        L(' create mode 100644 .gitignore'),
        L(' create mode 100644 pricing.go'),
      ]);
    },
  );

  r.step(
    {
      title: 'Commit C2 trỏ về commit cha',
      note: (
        <>
          <p>
            Thêm <code>health.go</code> và commit lần nữa. C2 ghi lại hash của <b>commit cha</b> (<code>a1f3c9e</code>). Mũi tên trong hình đi
            từ con về cha: mỗi commit chỉ biết cha của nó, không biết con. Lịch sử là chuỗi lần ngược về quá khứ.
          </p>
          <p>
            Vì hash của cha nằm trong nội dung của con, sửa một commit cũ sẽ đổi hash của nó và của <b>mọi commit sau nó</b>. Đây là lý do
            lịch sử Git khó bị sửa lén, và cũng là gốc rễ của chuyện "rebase làm đổi hash" ở cuối bài.
          </p>
        </>
      ),
      code: at('git add health.go'),
      log: log.ok('[main 7d2b8e4] add /health'),
    },
    (st) => {
      st.commits.push(mk('C2', 'C2', '7d2b8e4', 'add /health', 1, 'main', ['C1'], 'app'));
      ptr(MAIN, 'C2');
      st.areas!.idx = [
        { f: 'pricing.go', tone: 'kernel' },
        { f: '.gitignore', tone: 'kernel' },
        { f: 'health.go', tone: 'kernel' },
      ];
      st.areas!.wt = [
        { f: 'pricing.go', tone: 'app' },
        { f: '.gitignore', tone: 'app' },
        { f: 'health.go', tone: 'app' },
      ];
      st.areas!.repo = ['a1f3c9e init', '7d2b8e4 add /health'];
      st.hl = ['C2'];
      term([cmd('git add health.go && git commit -m "add /health"'), L('[main 7d2b8e4] add /health'), L(' 1 file changed, 14 insertions(+)'), L(' create mode 100644 health.go')]);
    },
  );

  r.step(
    {
      title: 'Bên trong commit: commit → tree → blob',
      note: (
        <>
          <p>
            Git chỉ có vài loại object: <b>blob</b> (nội dung một file), <b>tree</b> (một thư mục: danh sách tên file → hash blob/tree con) và{' '}
            <b>commit</b> (hash của tree gốc + hash cha + tác giả + lời nhắn). Tên mỗi object là hash nội dung của nó.
          </p>
          <p>
            Hệ quả: file không đổi thì cùng một blob. C2 không lưu lại <code>pricing.go</code> lần nữa, tree của C2 trỏ tới đúng blob{' '}
            <code>91ac3e2</code> mà C1 đã dùng. Repo 10 000 commit không tốn gấp 10 000 lần dung lượng.
          </p>
        </>
      ),
      code: at('git cat-file -p HEAD'),
      log: log.app('git cat-file -p HEAD → tree, parent, author'),
    },
    (st) => {
      st.areas = null;
      st.hl = ['C2'];
      st.side = {
        title: 'Object của commit C2',
        tone: 'app',
        lines: [
          L('commit 7d2b8e4  "add /health"', 'app'),
          L(' ├─ parent a1f3c9e  (C1)'),
          L(' └─ tree 4b2f1c0  (thư mục gốc)', 'kernel'),
          L('     ├─ blob 91ac3e2  pricing.go', 'hw'),
          L('     ├─ blob 0c5d7f1  health.go', 'hw'),
          L('     └─ blob 2e8a64b  .gitignore', 'hw'),
          L(''),
          L('Tree của C1 cũng trỏ blob 91ac3e2:', 'muted'),
          L('file không đổi → không lưu lại.', 'muted'),
        ],
      };
      term([
        cmd('git cat-file -p HEAD'),
        L('tree 4b2f1c0e9d8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'),
        L('parent a1f3c9e5b7d2408f1c6e93a0d4b8f2e1c7a95d3b'),
        L('author Minh <minh@shop.vn> 1764470400 +0700'),
        L(''),
        L('    add /health'),
      ]);
    },
  );

  /* ---------- 2. Nhánh ---------- */
  r.step(
    {
      title: 'Branch chỉ là một con trỏ',
      note: (
        <>
          <p>
            <code>git switch -c feature/discount</code> tạo nhánh mới. Git không chép file nào: nó chỉ ghi một file{' '}
            <code>.git/refs/heads/feature/discount</code> chứa 40 ký tự hash của C2, tổng cộng 41 byte. Repo có một triệu commit thì tạo
            nhánh vẫn tức thì.
          </p>
          <p>
            HEAD chuyển sang trỏ vào <code>feature/discount</code>. Hai nhánh đang cùng trỏ một commit; chúng chỉ tách nhau khi có commit mới.
          </p>
        </>
      ),
      code: at('git switch -c feature/discount'),
      log: log.app("Switched to a new branch 'feature/discount'"),
    },
    (st) => {
      ptr(FEAT, 'C2');
      st.head = FEAT;
      st.hl = [];
      st.side = {
        title: 'Trong thư mục .git',
        tone: 'kernel',
        lines: [
          L('.git/HEAD', 'muted'),
          L('  ref: refs/heads/feature/discount', 'kernel'),
          L('.git/refs/heads/main', 'muted'),
          L('  7d2b8e4…  (C2)', 'app'),
          L('.git/refs/heads/feature/discount', 'muted'),
          L('  7d2b8e4…  (C2)', 'dns'),
          L(''),
          L('Nhánh = file 41 byte chứa một hash.', 'muted'),
          L('HEAD = file nói bạn đang ở nhánh nào.', 'muted'),
        ],
      };
      term([cmd('git switch -c feature/discount'), L("Switched to a new branch 'feature/discount'")]);
    },
  );

  r.step(
    {
      title: 'Commit F1 trên feature: chỉ một con trỏ tiến lên',
      note: (
        <>
          <p>
            Bạn sửa <code>pricing.go</code> để áp mã giảm giá rồi commit. F1 có cha là C2. Chỉ nhánh mà HEAD đang trỏ (
            <code>feature/discount</code>) nhảy sang F1; <code>main</code> vẫn đứng ở C2, không hề biết F1 tồn tại.
          </p>
          <p>
            <code>-a</code> trong <code>git commit -am</code> tự <code>add</code> những file <b>đã được theo dõi</b> và đang bị sửa. File mới
            tinh thì vẫn phải <code>git add</code> trước.
          </p>
        </>
      ),
      code: at('git commit -am'),
      log: log.ok('[feature/discount 3c1d2e0] discount: tính giảm giá'),
    },
    (st) => {
      st.commits.push(mk('F1', 'F1', '3c1d2e0', 'discount: tính giảm giá', 2, 'feat', ['C2'], 'dns'));
      ptr(FEAT, 'F1');
      st.hl = ['F1'];
      st.side = null;
      st.file = pricing(RET_FEAT, 'Working tree: pricing.go (feature)', 'dns');
      term([cmd('git commit -am "discount: tính giảm giá"'), L('[feature/discount 3c1d2e0] discount: tính giảm giá'), L(' 1 file changed, 1 insertion(+), 1 deletion(-)')]);
    },
  );

  r.step(
    {
      title: 'Commit F2: thêm test',
      note: (
        <>
          <p>
            Commit thứ hai thêm <code>pricing_test.go</code>. Hai commit nhỏ, mỗi cái một ý ("tính giảm giá", "test"), dễ review hơn nhiều so
            với một commit "update code" sửa 30 file: người review đọc từng bước, và khi cần <code>git revert</code> thì gỡ đúng phần lỗi.
          </p>
        </>
      ),
      code: at('git add pricing_test.go'),
      log: log.ok('[feature/discount e94a7b1] discount: test'),
    },
    (st) => {
      st.commits.push(mk('F2', 'F2', 'e94a7b1', 'discount: test', 3, 'feat', ['F1'], 'dns'));
      ptr(FEAT, 'F2');
      st.hl = ['F2'];
      term([cmd('git add pricing_test.go && git commit -m "discount: test"'), L('[feature/discount e94a7b1] discount: test'), L(' 1 file changed, 14 insertions(+)')]);
    },
  );

  r.step(
    {
      title: 'Push nhánh lên origin, mở Pull Request',
      note: (
        <>
          <p>
            <code>git push -u origin feature/discount</code> gửi các object còn thiếu lên server (GitHub/GitLab) và đặt nhánh ở đó trỏ vào F2.
            Máy bạn ghi nhớ vị trí đó bằng con trỏ <code>origin/feature/discount</code> (remote-tracking). Nó <b>không cập nhật trực tiếp</b>:
            chỉ đổi khi bạn fetch, pull hoặc push.
          </p>
          <p>
            Sau đó bạn mở <b>Pull Request</b>: đề nghị gộp <code>feature/discount</code> vào <code>main</code>. CI chạy test, đồng đội review,
            đủ điều kiện mới được merge.
          </p>
        </>
      ),
      code: at('git push -u origin'),
      log: log.net('push: * [new branch] feature/discount -> feature/discount'),
    },
    (st) => {
      ptr(ORIGIN, 'F2', true);
      st.hl = [];
      term([
        cmd('git push -u origin feature/discount'),
        L('To github.com:shop/shop-api.git'),
        L(' * [new branch]  feature/discount -> feature/discount', 'ok'),
        L("branch 'feature/discount' set up to track"),
        L("  'origin/feature/discount'."),
      ]);
    },
  );

  if (shared) {
    r.step(
      {
        title: 'Lan push thêm commit L1 lên cùng nhánh',
        note: (
          <>
            <p>
              Lan cùng làm tính năng này. Cô ấy pull nhánh của bạn, thêm commit <b>L1</b> "discount: log" trên F2 rồi push. Trên server, nhánh
              giờ trỏ tới L1.
            </p>
            <p>
              Máy bạn chưa biết gì: <code>origin/feature/discount</code> trong máy bạn vẫn ghi F2 cho tới khi bạn <code>git fetch</code>. Hình
              này vẽ gộp máy bạn, máy Lan và origin cho dễ nhìn; L1 nét đứt vì nó mới chỉ có trên origin.
            </p>
          </>
        ),
        code: at('git push -u origin'),
        log: log.net('origin: feature/discount e94a7b1..c07e9d3 (Lan)'),
      },
      (st) => {
        st.commits.push(mk('L1', 'L1', 'c07e9d3', 'discount: log', 4, 'feat', ['F2'], 'net', 'remote'));
        ptr(ORIGIN, 'L1', true);
        st.hl = ['L1'];
        term([L('# máy Lan', 'muted'), cmd('git commit -am "discount: log"'), L('[feature/discount c07e9d3] discount: log'), cmd('git push'), L('   e94a7b1..c07e9d3  feature/discount -> feature/discount', 'ok')]);
      },
    );
  }

  /* ---------- 3. main có thay đổi? ---------- */
  if (moved) {
    r.step(
      {
        title: 'Trong lúc đó, main có commit mới M3',
        note: (
          <>
            <p>
              Huy vừa merge một PR khác vào <code>main</code>: commit <b>M3</b> "{m3Msg}". Bạn chuyển về main và <code>git pull</code>: main
              trong máy bạn trượt từ C2 lên M3.
            </p>
            <p>
              Giờ đồ thị đã <b>rẽ đôi</b>: từ C2 có hai hướng, main có M3, feature có F1, F2. Muốn đưa tính năng vào main thì phải gộp hai hướng
              lại. Có hai cách: <b>merge</b> (giữ nguyên lịch sử, thêm một commit gộp) hoặc <b>rebase</b> (chép lại commit của bạn lên đầu main).
              {conflict ? ' M3 sửa đúng dòng return trong pricing.go mà F1 cũng sửa.' : ' M3 chỉ sửa health.go, không đụng file của bạn.'}
            </p>
          </>
        ),
        code: at('git switch main && git pull'),
        log: log.net('pull: Updating 7d2b8e4..5b8f0a2 Fast-forward'),
      },
      (st) => {
        st.commits.push(mk('M3', 'M3', '5b8f0a2', m3Msg, 2.5, 'main', ['C2'], 'app'));
        ptr(MAIN, 'M3');
        st.head = MAIN;
        st.hl = ['M3'];
        st.file = conflict ? pricing(RET_MAIN, 'Working tree: pricing.go (main)', 'app') : pricing(RET_BASE, 'Working tree: pricing.go (main)', 'app');
        term([
          cmd('git switch main && git pull'),
          L("Switched to branch 'main'"),
          L('Updating 7d2b8e4..5b8f0a2'),
          L('Fast-forward'),
          L(conflict ? ' pricing.go | 2 +-' : ' health.go | 3 ++-'),
        ]);
      },
    );
  } else {
    r.step(
      {
        title: 'main đứng yên từ lúc bạn tách nhánh',
        note: (
          <>
            <p>
              Bạn chuyển về main và <code>git pull</code>: không có gì mới. main vẫn ở C2, đúng chỗ feature tách ra. Đồ thị chưa rẽ đôi:{' '}
              <b>C2 là tổ tiên của F2</b>, nên đưa tính năng vào main chỉ cần cho con trỏ main trượt tới.
            </p>
            {conflictOn && (
              <p className="muted">
                Bạn bật "có conflict", nhưng conflict chỉ xảy ra khi <b>cả hai</b> nhánh cùng sửa một chỗ. main không có commit mới thì không
                thể conflict.
              </p>
            )}
          </>
        ),
        code: at('git switch main && git pull'),
        log: log.net('pull: Already up to date.'),
      },
      (st) => {
        st.head = MAIN;
        st.hl = ['C2'];
        st.file = pricing(RET_BASE, 'Working tree: pricing.go (main)', 'app');
        term([cmd('git switch main && git pull'), L("Switched to branch 'main'"), L('Already up to date.')]);
      },
    );
  }

  // Lan đã push L1: các trường hợp không rebase lịch sử thì cứ pull về bình thường
  if (shared && !(mode === 'rebase' && moved)) {
    r.step(
      {
        title: 'Pull commit của Lan về nhánh feature',
        note: (
          <>
            <p>
              Trước khi gộp, bạn cập nhật nhánh feature: <code>git pull</code> thấy origin có L1 nối tiếp đúng F2 của bạn, nên chỉ cần{' '}
              <b>fast-forward</b> con trỏ feature từ F2 lên L1. Không ai mất gì, không commit nào đổi hash.
            </p>
          </>
        ),
        code: at('git switch main && git pull'),
        log: log.net('pull: Updating e94a7b1..c07e9d3 Fast-forward'),
      },
      (st) => {
        cm('L1').st = 'ok';
        ptr(FEAT, 'L1');
        st.head = mode === 'merge' ? MAIN : FEAT;
        st.hl = ['L1'];
        term([
          cmd('git switch feature/discount && git pull'),
          L('Updating e94a7b1..c07e9d3'),
          L('Fast-forward'),
          L(' pricing.go | 1 +'),
          ...(mode === 'merge' ? [cmd('git switch main')] : []),
        ]);
      },
    );
  }

  const featTip = () => s.ptrs.find((p) => p.name === FEAT)!.at;

  /* ---------- 4a. MERGE ---------- */
  if (mode === 'merge') {
    if (!moved) {
      r.step(
        {
          title: 'git merge: fast-forward, không tạo commit mới',
          note: (
            <>
              <p>
                Vì main (C2) là tổ tiên của feature, Git không cần gộp gì: nó chỉ <b>đẩy con trỏ main tới</b> {cm(featTip()).label}. Đây là{' '}
                <b>fast-forward</b>. Không có merge commit, không có conflict, lịch sử là một đường thẳng.
              </p>
              <p>
                Nhiều đội vẫn muốn mỗi PR có một merge commit để dễ nhìn "PR này gồm những commit nào": nút "Create a merge commit" trên GitHub
                chạy kiểu <code>--no-ff</code>, luôn tạo merge commit kể cả khi fast-forward được.
              </p>
            </>
          ),
          code: at('git merge feature/discount'),
          log: log.ok(`merge: Updating 7d2b8e4..${cm(featTip()).hash} Fast-forward`),
        },
        (st) => {
          ptr(MAIN, featTip());
          st.hl = [featTip()];
          st.file = pricing(RET_FEAT, 'Working tree: pricing.go (main)', 'dns');
          term([
            cmd('git merge feature/discount'),
            L(`Updating 7d2b8e4..${cm(featTip()).hash}`),
            L('Fast-forward', 'ok'),
            L(' pricing.go      |  2 +-'),
            L(' pricing_test.go | 14 ++++++++++++++'),
          ]);
        },
      );
    } else {
      const tip = featTip();
      r.step(
        {
          title: 'Tìm tổ tiên chung: merge base là C2',
          note: (
            <>
              <p>
                Merge là <b>3-way merge</b>: Git không so main với feature trực tiếp, mà so <b>từng bên với tổ tiên chung gần nhất</b> (merge
                base). Ở đây là C2, nơi hai nhánh tách ra.
              </p>
              <p>
                Dòng nào chỉ một bên sửa so với base thì lấy bản đã sửa. Dòng nào cả hai bên sửa <b>khác nhau</b> mới là conflict. Nếu không có
                base, Git không thể biết ai là người sửa.
              </p>
            </>
          ),
          code: at('git merge-base'),
          log: log.app('merge-base main feature/discount = 7d2b8e4'),
        },
        (st) => {
          st.base = 'C2';
          st.hl = ['M3', tip];
          st.side = {
            title: 'So từng bên với base (dòng return)',
            tone: conflict ? 'danger' : 'ok',
            lines: [
              L('base  C2: return total', 'muted'),
              L(conflict ? 'main  M3: return roundTo1000(total)' : 'main  M3: return total  (không đổi)', 'app'),
              L('feat  F1: return applyCoupon(total, …)', 'dns'),
              L(''),
              L(conflict ? '→ cả hai cùng sửa một dòng: CONFLICT' : '→ chỉ feature sửa: lấy bản feature', conflict ? 'danger' : 'ok'),
              L(''),
              L('health.go:', 'muted'),
              L(conflict ? '  không bên nào sửa → giữ nguyên' : '  chỉ main sửa (M3) → lấy bản main', conflict ? 'muted' : 'ok'),
            ],
          };
          term([cmd('git merge-base main feature/discount'), L('7d2b8e4c19a0f3d6b2e85a71c4f09d3e6b28a1f7')]);
        },
      );

      if (conflict) {
        r.step(
          {
            title: 'CONFLICT: hai nhánh sửa cùng một dòng',
            note: (
              <>
                <p>
                  Git gộp được mọi chỗ khác, nhưng dòng <code>return</code> thì chịu: main muốn làm tròn giá, feature muốn áp mã giảm giá. Git{' '}
                  <b>không đoán</b>, nó dừng giữa chừng và ghi cả hai phiên bản vào file, bọc bằng marker:
                </p>
                <ul>
                  <li>
                    <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt; HEAD</code> tới <code>=======</code>: bản của nhánh bạn đang đứng (main, "ours").
                  </li>
                  <li>
                    <code>=======</code> tới <code>&gt;&gt;&gt;&gt;&gt;&gt;&gt; feature/discount</code>: bản của nhánh đang gộp vào ("theirs").
                  </li>
                </ul>
                <p>
                  Repo đang ở trạng thái "đang merge". Muốn huỷ để làm lại: <code>git merge --abort</code>.
                </p>
              </>
            ),
            code: at('git merge feature/discount', 'git status   '),
            log: [log.warn('CONFLICT (content): Merge conflict in pricing.go'), log.warn('Automatic merge failed; fix conflicts and then commit the result.')],
          },
          (st) => {
            st.hl = ['M3', 'F1'];
            st.file = {
              title: 'pricing.go: đang conflict',
              tone: 'danger',
              lines: [
                L('func Price(p Product, qty int) int64 {'),
                L('    total := p.Price * int64(qty)'),
                L('<<<<<<< HEAD', 'danger'),
                L('    return roundTo1000(total)', 'app'),
                L('=======', 'danger'),
                L('    return applyCoupon(total, p.Coupon)', 'dns'),
                L('>>>>>>> feature/discount', 'danger'),
                L('}'),
              ],
            };
            term([
              cmd('git merge feature/discount'),
              L('Auto-merging pricing.go'),
              L('CONFLICT (content): Merge conflict in pricing.go', 'danger'),
              L('Automatic merge failed; fix conflicts and then', 'danger'),
              L('commit the result.', 'danger'),
              cmd('git status'),
              L('Unmerged paths:'),
              L('        both modified:   pricing.go', 'danger'),
            ]);
          },
        );

        r.step(
          {
            title: 'Giải quyết: giữ ý định của CẢ HAI bên',
            note: (
              <>
                <p>
                  Đừng chọn bừa một bên. Hỏi: mỗi bên muốn gì? main muốn giá làm tròn tới 1 000đ, feature muốn trừ mã giảm giá. Cả hai đều đúng,
                  nên dòng cuối cùng là <code>roundTo1000(applyCoupon(total, p.Coupon))</code>. Xoá hết marker.
                </p>
                <p>
                  Sau đó <b>chạy test</b> (conflict được giải "đúng cú pháp" vẫn có thể sai logic), rồi <code>git add pricing.go</code> để báo
                  Git file đã xong. Commit chứa nguyên marker <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> là lỗi build kinh điển.
                </p>
              </>
            ),
            code: at('git add pricing.go && git merge --continue'),
            log: log.app('resolved: pricing.go'),
          },
          (st) => {
            st.file = pricing(RET_BOTH, 'pricing.go: đã giải quyết', 'ok');
            term([cmd('go test ./...'), L('ok   shop-api/pricing  0.012s', 'ok'), cmd('git add pricing.go')]);
          },
        );
      }

      r.step(
        {
          title: 'Merge commit: một commit có HAI cha',
          note: (
            <>
              <p>
                Git tạo commit mới <b>merge</b> (<code>9f4c2d6</code>) với hai cha: M3 (main) và {cm(tip).label} (feature). Con trỏ main tiến lên
                commit này. Mọi commit cũ <b>giữ nguyên hash</b>: merge chỉ thêm, không sửa gì.
              </p>
              <p>
                {conflict
                  ? 'Phần bạn tự sửa khi giải conflict nằm trong chính merge commit này: review PR nên nhìn kỹ nó.'
                  : "Không có conflict nên Git tự tạo merge commit ngay (chiến lược mặc định 'ort' từ Git 2.34)."}
              </p>
            </>
          ),
          code: conflict ? at('git add pricing.go && git merge --continue') : at('git merge feature/discount'),
          log: log.ok(`[main 9f4c2d6] Merge branch 'feature/discount'`),
        },
        (st) => {
          st.commits.push(mk('MG', 'merge', '9f4c2d6', "Merge branch 'feature/discount'", tip === 'L1' ? 5 : 4.2, 'main', ['M3', tip], 'kernel'));
          ptr(MAIN, 'MG');
          st.hl = ['MG'];
          st.base = null;
          if (!conflict) st.file = pricing(RET_FEAT, 'Working tree: pricing.go (main)', 'dns');
          st.side = {
            title: 'git cat-file -p HEAD',
            tone: 'kernel',
            lines: [
              L('tree 8e1a7c3…'),
              L(`parent 5b8f0a2…  (M3, main)`, 'app'),
              L(`parent ${cm(tip).hash}…  (${cm(tip).label}, feature)`, 'dns'),
              L('author Minh <minh@shop.vn>'),
              L(''),
              L("    Merge branch 'feature/discount'"),
              L(''),
              L('Hai dòng parent = merge commit.', 'muted'),
            ],
          };
          term(
            conflict
              ? [cmd('git merge --continue'), L("[main 9f4c2d6] Merge branch 'feature/discount'", 'ok')]
              : [
                  cmd('git merge feature/discount'),
                  L("Merge made by the 'ort' strategy.", 'ok'),
                  L(' pricing.go      |  2 +-'),
                  L(' pricing_test.go | 14 ++++++++++++++'),
                ],
          );
        },
      );
    }
  }

  /* ---------- 4b. REBASE ---------- */
  if (mode === 'rebase') {
    if (!moved) {
      r.step(
        {
          title: 'git rebase main: không có gì để làm',
          note: (
            <>
              <p>
                Rebase nghĩa là "đặt lại gốc": chép các commit của nhánh bạn lên <b>đầu</b> main. Nhưng feature vốn đã mọc ra từ đầu main (C2),
                nên Git trả lời "up to date" và không đổi gì. Không commit nào đổi hash, không cần force push.
              </p>
            </>
          ),
          code: at('git switch feature/discount && git rebase main'),
          log: log.app('rebase: Current branch feature/discount is up to date.'),
        },
        (st) => {
          st.head = FEAT;
          st.hl = [featTip()];
          term([cmd('git switch feature/discount && git rebase main'), L('Current branch feature/discount is up to date.')]);
        },
      );
    } else {
      r.step(
        {
          title: 'git rebase main: liệt kê commit cần chép lại',
          note: (
            <>
              <p>
                Bạn đứng ở feature và chạy <code>git rebase main</code>. Git tìm merge base (C2), lấy danh sách commit của bạn kể từ đó (F1, F2),
                rồi định <b>áp lại từng thay đổi</b> lên đầu main (M3), theo đúng thứ tự.
              </p>
              <p>
                Commit trong Git không sửa được, nên "chuyển F1 sang chỗ mới" thực chất là <b>tạo commit mới</b> có cùng thay đổi nhưng cha khác.
                Cha khác thì hash khác.
              </p>
            </>
          ),
          code: at('git switch feature/discount && git rebase main'),
          log: log.app('rebase: 2 commits to replay onto 5b8f0a2'),
        },
        (st) => {
          st.head = '@M3';
          st.base = 'C2';
          st.hl = ['F1', 'F2'];
          st.side = {
            title: 'Kế hoạch rebase',
            tone: 'dns',
            lines: [
              L('base:  7d2b8e4  (C2)', 'muted'),
              L('đích:  5b8f0a2  (M3, đầu main)', 'app'),
              L(''),
              L('chép lại theo thứ tự:'),
              L('  1. 3c1d2e0  discount: tính giảm giá', 'dns'),
              L('  2. e94a7b1  discount: test', 'dns'),
              L(''),
              L('Trong lúc rebase, HEAD tách rời', 'muted'),
              L('(detached), không nằm trên nhánh nào.', 'muted'),
            ],
          };
          term([cmd('git switch feature/discount && git rebase main'), L("Switched to branch 'feature/discount'"), L('# HEAD tách rời tại 5b8f0a2, bắt đầu chép…', 'muted')]);
        },
      );

      if (conflict) {
        r.step(
          {
            title: 'Chép F1 → CONFLICT (ours/theirs bị đảo!)',
            note: (
              <>
                <p>
                  Áp thay đổi của F1 lên M3 thì đụng đúng dòng <code>return</code> mà M3 đã sửa. Rebase dừng ở giữa, file có marker giống merge.
                </p>
                <p>
                  Bẫy kinh điển: khi rebase, <code>HEAD</code> ("ours") là <b>main</b>, nơi đang xây dựng, còn commit của bạn lại là "theirs".
                  Ngược hẳn với merge. Ai quen tay chọn "accept ours" để giữ code của mình sẽ vứt mất chính code của mình.
                </p>
                <p>Rebase dừng ở từng commit: 10 commit cùng sửa một chỗ có thể phải giải conflict 10 lần. Huỷ: <code>git rebase --abort</code>.</p>
              </>
            ),
            code: at('git switch feature/discount && git rebase main', 'git status   '),
            log: [log.warn('CONFLICT (content): Merge conflict in pricing.go'), log.warn('error: could not apply 3c1d2e0... discount: tính giảm giá')],
          },
          (st) => {
            st.hl = ['M3', 'F1'];
            st.file = {
              title: 'pricing.go: đang conflict (rebase)',
              tone: 'danger',
              lines: [
                L('func Price(p Product, qty int) int64 {'),
                L('    total := p.Price * int64(qty)'),
                L('<<<<<<< HEAD', 'danger'),
                L('    return roundTo1000(total)', 'app'),
                L('=======', 'danger'),
                L('    return applyCoupon(total, p.Coupon)', 'dns'),
                L('>>>>>>> 3c1d2e0 (discount: tính giảm giá)', 'danger'),
                L('}'),
              ],
            };
            term([
              L('Auto-merging pricing.go'),
              L('CONFLICT (content): Merge conflict in pricing.go', 'danger'),
              L('error: could not apply 3c1d2e0... discount: tính', 'danger'),
              L('giảm giá', 'danger'),
              L('hint: Resolve all conflicts manually, mark them as'),
              L('hint: resolved with "git add/rm <conflicted_files>",'),
              L('hint: then run "git rebase --continue".'),
            ]);
          },
        );
      }

      r.step(
        {
          title: conflict ? "Giải quyết, rebase --continue → F1' hash mới" : "Chép F1 lên M3 → F1' với hash mới",
          note: (
            <>
              <p>
                {conflict
                  ? 'Bạn sửa dòng return thành roundTo1000(applyCoupon(...)), chạy test, git add rồi git rebase --continue. '
                  : 'F1 chỉ sửa pricing.go, M3 sửa health.go: áp vào êm. '}
                Git tạo <b>F1'</b> (<code>2a6e5f8</code>): cùng lời nhắn, cùng tác giả, nhưng cha là M3 nên hash khác hẳn{' '}
                <code>3c1d2e0</code>. Với Git, đây là một commit <b>khác</b>.
              </p>
            </>
          ),
          code: conflict ? at('git add pricing.go && git merge --continue') : at('git switch feature/discount && git rebase main'),
          log: log.app("rebase: 3c1d2e0 → 2a6e5f8 (F1')"),
        },
        (st) => {
          st.commits.push(mk('F1p', "F1'", '2a6e5f8', 'discount: tính giảm giá', 3.5, 'main', ['M3'], 'dns'));
          st.head = '@F1p';
          st.hl = ['F1p'];
          st.file = conflict ? pricing(RET_BOTH, 'pricing.go: đã giải quyết', 'ok') : pricing(RET_FEAT, 'Working tree: pricing.go', 'dns');
          term(conflict ? [cmd('git add pricing.go && git rebase --continue'), L('[detached HEAD 2a6e5f8] discount: tính giảm giá')] : [L('# áp 3c1d2e0 lên 5b8f0a2…', 'muted'), L('[detached HEAD 2a6e5f8] discount: tính giảm giá')]);
        },
      );

      r.step(
        {
          title: "Chép F2 → F2', nhánh feature nhảy sang",
          note: (
            <>
              <p>
                F2 được chép thành <b>F2'</b> (<code>b31c7d9</code>), rồi Git dời con trỏ <code>feature/discount</code> sang F2' và gắn HEAD lại
                vào nhánh. Lịch sử của feature giờ là một đường thẳng nối tiếp main.
              </p>
              <p>
                F1, F2 cũ vẫn còn trong <code>.git</code>. Chúng vẫn được <code>origin/feature/discount</code> trỏ tới vì server chưa biết bạn đã
                rebase. Trong máy bạn có hai "phiên bản" của cùng một tính năng.
              </p>
            </>
          ),
          code: at('git switch feature/discount && git rebase main'),
          log: log.ok('Successfully rebased and updated refs/heads/feature/discount.'),
        },
        (st) => {
          st.commits.push(mk('F2p', "F2'", 'b31c7d9', 'discount: test', 4.5, 'main', ['F1p'], 'dns'));
          ptr(FEAT, 'F2p');
          st.head = FEAT;
          st.base = null;
          st.hl = ['F2p'];
          st.side = null;
          term([L('[detached HEAD b31c7d9] discount: test'), L('Successfully rebased and updated', 'ok'), L('  refs/heads/feature/discount.', 'ok')]);
        },
      );

      r.step(
        {
          title: 'git push bị từ chối: non-fast-forward',
          note: (
            <>
              <p>
                Bạn push để cập nhật PR. Server đang có <code>{shared ? 'c07e9d3 (L1)' : 'e94a7b1 (F2)'}</code>, còn bạn gửi <code>b31c7d9</code>.
                Commit đang có trên server <b>không phải tổ tiên</b> của commit bạn gửi, nên chấp nhận đồng nghĩa với vứt bỏ commit trên server.
                Git từ chối.
              </p>
              <p>Đây là cơ chế an toàn: push bình thường chỉ được phép làm nhánh trên server "tiến lên", không bao giờ làm mất commit.</p>
            </>
          ),
          code: at('git push --force-with-lease'),
          log: log.warn('! [rejected] feature/discount -> feature/discount (non-fast-forward)'),
        },
        (st) => {
          st.hl = [shared ? 'L1' : 'F2', 'F2p'];
          term([
            cmd('git push'),
            L('To github.com:shop/shop-api.git'),
            L(' ! [rejected]  feature/discount -> feature/discount', 'danger'),
            L('               (non-fast-forward)', 'danger'),
            L("error: failed to push some refs to 'github.com:…'", 'danger'),
            L('hint: Updates were rejected because the tip of your'),
            L('hint: current branch is behind its remote counterpart.'),
          ]);
        },
      );

      if (!shared) {
        r.step(
          {
            title: 'git push --force-with-lease: ghi đè có kiểm tra',
            note: (
              <>
                <p>
                  Nhánh này chỉ mình bạn dùng, nên ghi đè là hợp lý. <code>--force-with-lease</code> nghĩa là: "chỉ ghi đè nếu trên server vẫn là{' '}
                  <code>e94a7b1</code> như lần cuối tôi thấy". Nếu ai đó đã push thêm, lệnh sẽ từ chối thay vì xoá commit của họ.
                </p>
                <p>
                  Giờ F1, F2 cũ không còn con trỏ nào trỏ tới: chúng "mồ côi", chỉ còn nhớ trong reflog và sẽ bị <code>git gc</code> dọn sau
                  vài tuần. PR tự cập nhật theo commit mới.
                </p>
              </>
            ),
            code: at('git push --force-with-lease'),
            log: log.net('+ e94a7b1...b31c7d9 feature/discount -> feature/discount (forced update)'),
          },
          (st) => {
            ptr(ORIGIN, 'F2p', true);
            st.hl = ['F2p'];
            term([cmd('git push --force-with-lease'), L('To github.com:shop/shop-api.git'), L(' + e94a7b1...b31c7d9  feature/discount ->', 'ok'), L('     feature/discount (forced update)', 'ok')]);
          },
        );
      } else {
        r.step(
          {
            title: 'git push --force: commit L1 của Lan biến mất',
            note: (
              <>
                <p>
                  Bạn quen tay gõ <code>git push --force</code>. Server làm đúng lệnh: nhánh trỏ sang F2'. Commit <b>L1</b> của Lan không còn nằm
                  trên nhánh nào ở origin. Ai clone hoặc pull từ giờ sẽ không thấy nó. Lỗi im lặng: không ai được báo.
                </p>
                <p>
                  <code>--force-with-lease</code> đã cứu được tình huống này: <code>origin/feature/discount</code> trong máy bạn vẫn ghi F2, còn
                  server là L1, nên lệnh sẽ từ chối. Cẩn thận: IDE tự <code>fetch</code> ngầm sẽ cập nhật con trỏ đó và làm lease vô dụng; thêm{' '}
                  <code>--force-if-includes</code> (Git 2.30+) để chặn nốt.
                </p>
              </>
            ),
            code: at('git push --force   '),
            log: log.warn('+ c07e9d3...b31c7d9 feature/discount -> feature/discount (forced update)'),
          },
          (st) => {
            ptr(ORIGIN, 'F2p', true);
            cm('L1').st = 'lost';
            st.hl = ['L1'];
            term([cmd('git push --force'), L('To github.com:shop/shop-api.git'), L(' + c07e9d3...b31c7d9  feature/discount ->', 'danger'), L('     feature/discount (forced update)', 'danger')]);
          },
        );

        r.step(
          {
            title: 'Máy Lan: "divergent branches" rồi reset --hard',
            note: (
              <>
                <p>
                  Hôm sau Lan <code>git pull</code>. Nhánh của cô (có L1) và nhánh trên server (F2') đã rẽ đôi, Git từ 2.33 từ chối đoán cách gộp.
                  Lan làm theo một câu trả lời trên mạng: <code>git reset --hard origin/feature/discount</code>.
                </p>
                <p>
                  Lệnh đó kéo nhánh của Lan về F2' và xoá sạch working tree. Giờ L1 mất trên cả server lẫn nhánh của Lan. Nhưng chưa mất hẳn.
                </p>
              </>
            ),
            code: at('git reflog'),
            log: log.warn('fatal: Need to specify how to reconcile divergent branches.'),
          },
          (st) => {
            st.hl = ['F2p'];
            term([
              L('# máy Lan', 'muted'),
              cmd('git pull'),
              L('hint: You have divergent branches and need to specify'),
              L('hint: how to reconcile them.'),
              L('fatal: Need to specify how to reconcile divergent', 'danger'),
              L('branches.', 'danger'),
              cmd('git reset --hard origin/feature/discount'),
              L('HEAD is now at b31c7d9 discount: test'),
            ]);
          },
        );

        r.step(
          {
            title: 'git reflog: nhật ký mọi lần HEAD di chuyển',
            note: (
              <>
                <p>
                  Mỗi lần HEAD đổi chỗ (commit, reset, rebase, checkout), Git ghi một dòng vào <b>reflog</b> của máy đó. L1 vẫn nằm trong{' '}
                  <code>.git/objects</code>, chỉ là không nhánh nào trỏ tới. Dòng <code>HEAD@{'{1}'}</code> cho Lan hash <code>c07e9d3</code>.
                </p>
                <p>
                  Reflog <b>chỉ có ở máy local</b> và không được push. Mục trỏ tới commit mồ côi hết hạn sau 30 ngày (
                  <code>gc.reflogExpireUnreachable</code>), mục khác 90 ngày; sau đó <code>git gc</code> mới thật sự xoá object.
                </p>
              </>
            ),
            code: at('git reflog'),
            log: log.app('reflog: c07e9d3 HEAD@{1}: commit: discount: log'),
          },
          (st) => {
            st.hl = ['L1'];
            st.side = {
              title: 'git reflog (máy Lan)',
              tone: 'net',
              lines: [
                L('b31c7d9 HEAD@{0}: reset: moving to', 'muted'),
                L('        origin/feature/discount', 'muted'),
                L('c07e9d3 HEAD@{1}: commit: discount: log', 'ok'),
                L('e94a7b1 HEAD@{2}: pull: Fast-forward', 'muted'),
                L(''),
                L('Commit chưa mất, chỉ mồ côi.', 'muted'),
                L('Còn trong .git tới khi gc dọn.', 'muted'),
              ],
            };
            term([L('# máy Lan', 'muted'), cmd('git reflog'), L('b31c7d9 HEAD@{0}: reset: moving to origin/feature/…'), L('c07e9d3 HEAD@{1}: commit: discount: log', 'ok'), L('e94a7b1 HEAD@{2}: pull: Fast-forward')]);
          },
        );

        r.step(
          {
            title: "cherry-pick L1 → L1', push bình thường",
            note: (
              <>
                <p>
                  <code>git cherry-pick c07e9d3</code> áp lại thay đổi của L1 lên F2', tạo <b>L1'</b> (hash mới vì cha khác). Lần này push là
                  fast-forward, không cần ép. Tính năng đủ cả phần của bạn lẫn của Lan.
                </p>
                <p>
                  Bài học: <b>không rebase rồi force push một nhánh người khác cũng đang push</b>. Muốn cập nhật nhánh dùng chung theo main thì
                  merge main vào nó, hoặc thống nhất trước với cả nhóm.
                </p>
              </>
            ),
            code: at('git cherry-pick'),
            log: log.ok("[feature/discount 6d0a8f3] discount: log (L1')"),
          },
          (st) => {
            st.commits.push(mk('L1p', "L1'", '6d0a8f3', 'discount: log', 5.5, 'main', ['F2p'], 'net'));
            ptr(FEAT, 'L1p');
            ptr(ORIGIN, 'L1p', true);
            st.hl = ['L1p'];
            st.side = null;
            term([L('# máy Lan', 'muted'), cmd('git cherry-pick c07e9d3'), L('[feature/discount 6d0a8f3] discount: log'), cmd('git push'), L('   b31c7d9..6d0a8f3  feature/discount -> feature/discount', 'ok')]);
          },
        );
      }
    }

    // Đưa vào main bằng fast-forward
    r.step(
      {
        title: 'merge --ff-only: main trượt tới, lịch sử thẳng',
        note: (
          <>
            <p>
              Về main và <code>git merge --ff-only feature/discount</code>. Vì feature giờ nối tiếp đúng đầu main, main chỉ cần trượt tới.{' '}
              <code>--ff-only</code> là lưới an toàn: nếu không fast-forward được (ai đó vừa thêm commit vào main), lệnh từ chối thay vì lặng lẽ
              tạo merge commit.
            </p>
            <p>Nút "Rebase and merge" trên GitHub làm việc tương tự ở phía server.</p>
          </>
        ),
        code: at('git merge --ff-only'),
        log: log.ok(`merge: Updating ${moved ? '5b8f0a2' : '7d2b8e4'}..${cm(featTip()).hash} Fast-forward`),
      },
      (st) => {
        ptr(MAIN, featTip());
        st.head = MAIN;
        st.hl = [featTip()];
        term([cmd('git switch main && git merge --ff-only feature/discount'), L(`Updating ${moved ? '5b8f0a2' : '7d2b8e4'}..${cm(featTip()).hash}`), L('Fast-forward', 'ok'), L(' pricing.go      |  2 +-'), L(' pricing_test.go | 14 ++++++++++++++')]);
      },
    );
  }

  /* ---------- 5. Xem lịch sử, push ---------- */
  const graph: Line[] = (() => {
    if (mode === 'merge' && moved) {
      const featLines = tipFeatOld === 'L1' ? [L('| * c07e9d3 discount: log', 'net')] : [];
      return [
        L("*   9f4c2d6 (HEAD -> main) Merge branch 'feature/…'", 'kernel'),
        L('|\\'),
        ...featLines,
        L('| * e94a7b1 discount: test', 'dns'),
        L('| * 3c1d2e0 discount: tính giảm giá', 'dns'),
        L(`* | 5b8f0a2 ${m3Msg}`, 'app'),
        L('|/'),
        L('* 7d2b8e4 add /health'),
        L('* a1f3c9e init'),
      ];
    }
    if (mode === 'rebase' && moved) {
      return [
        ...(shared ? [L('* 6d0a8f3 (HEAD -> main, …) discount: log', 'net')] : []),
        L(`* b31c7d9 ${shared ? '' : '(HEAD -> main, …) '}discount: test`, 'dns'),
        L('* 2a6e5f8 discount: tính giảm giá', 'dns'),
        L(`* 5b8f0a2 ${m3Msg}`, 'app'),
        L('* 7d2b8e4 add /health'),
        L('* a1f3c9e init'),
      ];
    }
    return [
      ...(shared ? [L('* c07e9d3 (HEAD -> main, …) discount: log', 'net')] : []),
      L(`* e94a7b1 ${shared ? '' : '(HEAD -> main, …) '}discount: test`, 'dns'),
      L('* 3c1d2e0 discount: tính giảm giá', 'dns'),
      L('* 7d2b8e4 add /health'),
      L('* a1f3c9e init'),
    ];
  })();

  r.step(
    {
      title: 'git log --graph: đọc lại lịch sử',
      note: (
        <>
          {mode === 'merge' && moved ? (
            <p>
              Lịch sử merge giữ đúng những gì đã xảy ra: hai nhánh song song rồi gặp nhau ở merge commit. Trung thực, nhưng repo đông người sẽ
              thành "đường ray xe lửa" khó đọc.
            </p>
          ) : mode === 'rebase' && moved ? (
            <p>
              Lịch sử rebase là một đường thẳng, như thể bạn viết tính năng sau khi M3 đã có. Dễ đọc, dễ <code>git bisect</code>; cái giá là các
              commit của bạn đã đổi hash và đã từng được kiểm thử trên một nền khác.
            </p>
          ) : (
            <p>Không ai thay đổi main nên merge hay rebase đều cho cùng một lịch sử thẳng. Khác biệt chỉ lộ ra khi main có commit mới.</p>
          )}
          <p>
            Lệnh nên thuộc: <code>git log --graph --oneline --all</code>. Nhánh feature đã xong việc có thể xoá bằng{' '}
            <code>git branch -d feature/discount</code>: chỉ xoá con trỏ, commit vẫn nằm trong main.
          </p>
        </>
      ),
      code: at('git log --graph'),
      log: log.app('git log --graph --oneline --all'),
    },
    (st) => {
      st.hl = [];
      st.side = { title: 'git log --graph --oneline', tone: 'muted', lines: graph };
      term([cmd('git log --graph --oneline --all'), L('# xem khung bên phải', 'muted')]);
    },
  );

  const mainTip = s.ptrs.find((p) => p.name === MAIN)!.at;
  r.step(
    {
      title: 'git push origin main: fast-forward trên server',
      note: (
        <>
          <p>
            main trên server đang ở {moved ? 'M3' : 'C2'}, là tổ tiên của {cm(mainTip).label}, nên push này là fast-forward bình thường, không cần
            ép. Quy tắc vàng: <b>main không bao giờ bị force push</b>. Nhiều đội bật branch protection để chặn hẳn.
          </p>
          <p>
            Thực tế bạn hiếm khi tự push main: nút Merge của PR làm việc này trên server sau khi CI xanh và có người approve, rồi pipeline{' '}
            <a href="#/lesson/cicd-deploy">CI/CD</a> build và deploy.
          </p>
        </>
      ),
      code: at('git push origin main'),
      log: log.net(`push: ${moved ? '5b8f0a2' : '7d2b8e4'}..${cm(mainTip).hash}  main -> main`),
    },
    () => {
      term([cmd('git push origin main'), L('To github.com:shop/shop-api.git'), L(`   ${moved ? '5b8f0a2' : '7d2b8e4'}..${cm(mainTip).hash}  main -> main`, 'ok')]);
    },
  );

  const created = s.commits.filter((c) => c.id.endsWith('p')).length;
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Với lựa chọn hiện tại ({mode}, main {moved ? 'có' : 'không có'} commit mới{conflict ? ', có conflict' : ''}
            {shared ? ', Lan cùng push' : ''}): {mode === 'merge' && moved ? 'Git tạo 1 merge commit hai cha, không commit nào đổi hash.' : ''}
            {mode === 'rebase' && moved ? `Git tạo ${created} commit mới thay cho commit cũ, lịch sử thẳng, phải force push nhánh feature.` : ''}
            {!moved ? 'main chỉ trượt con trỏ (fast-forward), không có commit mới nào.' : ''}
          </p>
          <ul>
            <li>Commit là ảnh chụp có hash, trỏ về cha. Nhánh và HEAD chỉ là con trỏ.</li>
            <li>Merge thêm commit gộp và giữ nguyên lịch sử; rebase chép lại commit với hash mới.</li>
            <li>Conflict = hai bên cùng sửa một chỗ so với base; giải bằng cách giữ ý định của cả hai rồi chạy test.</li>
            <li>Không rebase + force push nhánh người khác đang dùng; nếu lỡ, reflog cứu được trong vài tuần.</li>
          </ul>
          <p>
            Thử đổi Inputs: {mode === 'merge' ? 'chọn rebase' : 'chọn merge'}, tắt "main có commit mới" để thấy fast-forward, bật "Lan cùng push"
            với rebase để xem force push làm mất commit thế nào.
          </p>
        </>
      ),
      code: at('git log --graph'),
      log: log.ok(`done: main → ${cm(mainTip).hash}`),
    },
    (st) => {
      st.hl = [mainTip];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const X = (col: number) => 52 + col * 96;
const LANE_Y: Record<Lane, number> = { main: 170, feat: 260 };
const NW = 60;
const NH = 40;

const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.42, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const toneColor = (t?: Tone) => (t ? `var(--c-${t})` : undefined);

function CardView({ card, h }: { card: Card | null; h: number }) {
  if (!card) return null;
  return (
    <div className={`minitable tone-${card.tone}`} style={{ height: h, boxSizing: 'border-box' }}>
      <div className="minitable-title">{card.title}</div>
      <div style={{ padding: '3px 8px' }}>
        {card.lines.map((l, i) => (
          <div key={i} style={{ ...mono, color: toneColor(l.tone), minHeight: 16 }}>
            {l.t}
          </div>
        ))}
      </div>
    </div>
  );
}

function reachable(s: S): Set<string> {
  const seen = new Set<string>();
  const stack = s.ptrs.map((p) => p.at);
  if (s.head.startsWith('@')) stack.push(s.head.slice(1));
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const c = s.commits.find((x) => x.id === id);
    if (c) stack.push(...c.parents);
  }
  return seen;
}

const PTR_TONE = (p: Ptr): Tone => (p.remote ? 'net' : p.name === MAIN ? 'app' : 'dns');

function AreasView({ a }: { a: Areas }) {
  const chips = (list: Chip[], y: number) => {
    let x = 654;
    return list.map((c) => {
      const w = c.f.length * 6.7 + 14;
      const el = <Pill key={c.f} x={x} y={y} text={c.f} tone={c.tone} />;
      x += w + 6;
      return el;
    });
  };
  return (
    <g>
      <Box x={640} y={14} w={300} h={96} title="Working tree" sub="file bạn đang sửa · .env bị ignore" tone="app" />
      {chips(a.wt, 74)}
      <Wire from={[720, 112]} to={[720, 136]} arrow="end" tone="kernel" />
      <Label x={732} y={129} size={13} tone="kernel" mono>
        git add
      </Label>
      <Box x={640} y={138} w={300} h={86} title="Staging (index)" sub="bản chụp cho commit kế tiếp" tone="kernel" />
      {a.idx.length ? chips(a.idx, 192) : <Label x={654} y={206} size={13} tone="muted">(trống)</Label>}
      <Wire from={[720, 226]} to={[720, 250]} arrow="end" tone="ok" />
      <Label x={732} y={243} size={13} tone="ok" mono>
        git commit
      </Label>
      <Box x={640} y={252} w={300} h={102} title="Repository (.git)" sub="mọi commit, không mất đi" tone="ok" />
      {a.repo.length ? (
        a.repo.map((t, i) => <Pill key={t} x={654} y={302 + i * 24} text={t} tone="ok" />)
      ) : (
        <Label x={654} y={316} size={13} tone="muted">
          (chưa có commit)
        </Label>
      )}
    </g>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const reach = reachable(s);
  const pos = (id: string): [number, number] => {
    const c = s.commits.find((x) => x.id === id)!;
    return [X(c.col), LANE_Y[c.lane]];
  };

  // Vị trí từng con trỏ: nhánh local xếp hàng 0,1,…; remote ở hàng sau (tối thiểu 1) để khỏi đè nhãn commit kế bên
  const ptrPos = new Map<string, [number, number]>();
  const labels: { key: string; text: string; tone: Tone; solid: boolean; at: string; remote: boolean }[] = s.ptrs.map((p) => ({
    key: p.name,
    text: s.head === p.name ? `HEAD → ${p.name}` : p.name,
    tone: PTR_TONE(p),
    solid: s.head === p.name,
    at: p.at,
    remote: !!p.remote,
  }));
  if (s.head.startsWith('@')) labels.push({ key: 'HEAD', text: 'HEAD (tách rời)', tone: 'kernel', solid: true, at: s.head.slice(1), remote: false });
  const byCommit = new Map<string, typeof labels>();
  labels.forEach((l) => byCommit.set(l.at, [...(byCommit.get(l.at) ?? []), l]));
  byCommit.forEach((list, id) => {
    const [x, y] = pos(id);
    const lane = s.commits.find((c) => c.id === id)!.lane;
    const local = list.filter((l) => !l.remote);
    const remote = list.filter((l) => l.remote);
    const rowY = (row: number) => (lane === 'main' ? y - NH / 2 - 26 - row * 23 : y + NH / 2 + 6 + row * 23);
    // Giữ nhãn trong khung đồ thị (x 20…625) dù commit nằm sát mép phải
    const cx = (text: string) => {
      const w = text.length * 6.7 + 14;
      return Math.min(Math.max(x, 26 + w / 2), 619 - w / 2);
    };
    local.forEach((l, i) => ptrPos.set(l.key, [cx(l.text), rowY(i)]));
    remote.forEach((l, i) => ptrPos.set(l.key, [cx(l.text), rowY(Math.max(1, local.length) + i)]));
  });

  const orphans = s.commits.filter((c) => !reach.has(c.id) && c.st === 'ok');
  const lost = s.commits.filter((c) => c.st === 'lost');
  const remoteOnly = s.commits.filter((c) => c.st === 'remote');

  return (
    <Stage label="Đồ thị commit Git">
      <Box x={20} y={14} w={605} h={340} title="Đồ thị commit (DAG)" sub="mũi tên: commit → commit cha" tone="muted" />

      {/* cạnh: con → cha */}
      {s.commits.flatMap((c) =>
        c.parents.map((pid) => {
          const [x1, y1] = pos(c.id);
          const [x2, y2] = pos(pid);
          const dead = (!reach.has(c.id) && c.st === 'ok') || c.st === 'lost';
          const t: Tone = c.st === 'lost' ? 'danger' : dead ? 'muted' : c.st === 'remote' ? 'net' : c.tone === 'kernel' ? 'kernel' : 'muted';
          return <Wire key={`${c.id}-${pid}`} from={[x1 - NW / 2, y1]} to={[x2 + NW / 2, y2]} arrow="end" tone={t} dashed={dead || c.st !== 'ok'} />;
        }),
      )}

      {/* commit */}
      {s.commits.map((c) => {
        const [x, y] = pos(c.id);
        const dead = !reach.has(c.id) && c.st === 'ok';
        const tone: Tone = c.st === 'lost' ? 'danger' : dead ? 'muted' : c.tone;
        const hl = s.hl.includes(c.id);
        const dash = dead || c.st !== 'ok';
        return (
          <g key={c.id} className={`tone-${tone}`} opacity={dead ? 0.6 : 1}>
            <rect
              x={x - NW / 2}
              y={y - NH / 2}
              width={NW}
              height={NH}
              rx={9}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: hl ? 3.2 : 1.6, strokeDasharray: dash ? '5 4' : undefined, transition: 'stroke-width .3s' }}
            />
            <text x={x} y={y - 3} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
              {c.label}
            </text>
            <text x={x} y={y + 13} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
              {c.hash}
            </text>
          </g>
        );
      })}

      {s.base && (
        <Label x={pos(s.base)[0]} y={pos(s.base)[1] + 36} anchor="middle" size={12} tone="kernel">
          merge base
        </Label>
      )}
      {orphans.length > 0 && (
        <Label x={orphans.reduce((a, c) => a + pos(c.id)[0], 0) / orphans.length} y={LANE_Y.feat + 40} anchor="middle" size={12} tone="muted">
          không nhánh nào trỏ tới
        </Label>
      )}
      {lost.map((c) => (
        <Label key={`lost-${c.id}`} x={pos(c.id)[0]} y={pos(c.id)[1] + 40} anchor="middle" size={12} tone="danger">
          mất khỏi origin
        </Label>
      ))}
      {remoteOnly.map((c) => (
        <Label key={`ro-${c.id}`} x={pos(c.id)[0] + 34} y={pos(c.id)[1] + 4} size={12} tone="net">
          chỉ có trên origin
        </Label>
      ))}

      {/* con trỏ: nhánh, HEAD, remote */}
      {labels.map((l) => {
        const p = ptrPos.get(l.key);
        if (!p) return null;
        return (
          <Mover key={l.key} x={p[0]} y={p[1]}>
            <Pill x={0} y={0} text={l.text} tone={l.tone} anchor="middle" solid={l.solid} />
          </Mover>
        );
      })}

      {s.commits.length === 0 && (
        <Label x={322} y={190} anchor="middle" size={15} tone="muted">
          chưa có commit nào
        </Label>
      )}

      {/* khung phải */}
      {s.areas ? (
        <AreasView a={s.areas} />
      ) : (
        <Html x={640} y={14} w={300} h={340}>
          {s.side ? (
            <CardView card={s.side} h={340} />
          ) : (
            <CardView
              card={{
                title: 'Các con trỏ (refs)',
                tone: 'muted',
                lines: [
                  ...s.ptrs.flatMap((p) => {
                    const c = s.commits.find((x) => x.id === p.at)!;
                    return [L(p.name, PTR_TONE(p)), L(`  → ${c.hash} (${c.label})`, 'muted')];
                  }),
                  L('HEAD', 'kernel'),
                  L(s.head.startsWith('@') ? `  → ${s.commits.find((c) => c.id === s.head.slice(1))?.hash} (tách rời)` : `  → ref: refs/heads/${s.head}`, 'muted'),
                ],
              }}
              h={340}
            />
          )}
        </Html>
      )}

      <Html x={20} y={362} w={450} h={170}>
        <CardView card={s.file} h={170} />
      </Html>
      <Html x={490} y={362} w={450} h={170}>
        <CardView card={s.term} h={170} />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần Git?</h2>
      <p>
        Code backend thay đổi mỗi ngày, bởi nhiều người cùng lúc. Bạn cần biết ai sửa gì, khi nào, vì sao; quay lại bản chạy được hôm qua;
        làm tính năng mới mà không phá bản đang chạy; và gộp việc của cả nhóm mà không ai ghi đè ai. Git làm tất cả những việc đó trên máy
        bạn, không cần mạng, và mọi CI/CD, code review, deploy hiện đại đều xây trên nó.
      </p>

      <h2>Cách Git lưu lịch sử</h2>
      <ul>
        <li>
          <b>Object bất biến, đặt tên bằng hash nội dung</b>: blob (nội dung file), tree (thư mục), commit (tree gốc + cha + tác giả + lời
          nhắn). Mặc định là SHA-1, 40 ký tự hex; Git cũng hỗ trợ repo SHA-256.
        </li>
        <li>
          <b>Lịch sử là đồ thị có hướng không chu trình (DAG)</b>: mỗi commit trỏ về cha (merge commit có hai cha). Không có "commit con" được
          lưu, nên mọi thao tác đều đi ngược từ một con trỏ về quá khứ.
        </li>
        <li>
          <b>Nhánh, tag, HEAD chỉ là con trỏ</b>: file nhỏ chứa một hash (hoặc <code>ref: refs/heads/…</code> với HEAD). Tạo nhánh tốn 41
          byte; xoá nhánh không xoá commit.
        </li>
        <li>
          <b>Ba vùng</b>: working tree → <code>git add</code> → staging → <code>git commit</code> → repository.
        </li>
      </ul>

      <h2>Merge hay rebase?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Merge</th>
            <th>Rebase</th>
            <th>Squash merge</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Commit cũ</td>
            <td>Giữ nguyên hash</td>
            <td>Chép lại, hash mới</td>
            <td>Gộp thành 1 commit mới trên main</td>
          </tr>
          <tr>
            <td>Lịch sử</td>
            <td>Đúng như đã xảy ra, có nhánh song song</td>
            <td>Thẳng, dễ đọc, dễ bisect</td>
            <td>Thẳng, mỗi PR một commit</td>
          </tr>
          <tr>
            <td>Conflict</td>
            <td>Giải một lần ở merge commit</td>
            <td>Có thể giải từng commit một</td>
            <td>Giải một lần</td>
          </tr>
          <tr>
            <td>Nhánh đã push, dùng chung</td>
            <td>An toàn</td>
            <td>Nguy hiểm: phải force push</td>
            <td>An toàn với main, nhánh feature nên xoá sau đó</td>
          </tr>
        </tbody>
      </table>
      <p>
        Quy tắc thực dụng: rebase thoải mái nhánh <b>chỉ mình bạn dùng</b> (kể cả đã push để mở PR, dùng <code>--force-with-lease</code>);
        với nhánh dùng chung thì merge. main không bao giờ bị rebase hay force push.
      </p>

      <h2>Quy trình Pull Request</h2>
      <ol>
        <li>Tạo nhánh từ main mới nhất: <code>git switch main && git pull && git switch -c feature/x</code>.</li>
        <li>Commit nhỏ, mỗi commit một ý, lời nhắn nói <i>vì sao</i>: "discount: giới hạn SALE20 tối đa 100k" thay vì "fix".</li>
        <li>Push, mở PR sớm (có thể ở dạng draft), để CI chạy test và đồng đội góp ý.</li>
        <li>Cập nhật theo main bằng rebase (nhánh riêng) hoặc merge main vào (nhánh chung). Giải conflict, chạy test lại.</li>
        <li>Merge bằng nút trên server sau khi CI xanh và được approve; xoá nhánh. Pipeline <a href="#/lesson/cicd-deploy">CI/CD</a> deploy main.</li>
      </ol>

      <h2>.gitignore và secret</h2>
      <ul>
        <li>
          Ignore ngay từ đầu: <code>.env</code>, khoá <code>*.pem</code>, thư mục build, <code>node_modules</code>, file log. Commit sẵn một file{' '}
          <code>.env.example</code> chỉ có tên biến.
        </li>
        <li>
          <code>.gitignore</code> không có tác dụng với file <b>đã được theo dõi</b>: phải <code>git rm --cached .env</code> rồi commit.
        </li>
        <li>
          Lỡ push secret: coi như đã lộ. <b>Đổi secret ngay</b> (key mới, mật khẩu DB mới), rồi mới tính chuyện xoá khỏi lịch sử bằng{' '}
          <code>git filter-repo</code>. Bot quét GitHub công khai tìm được key trong vài phút.
        </li>
      </ul>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>"Nhánh chứa các commit của nó". Sai: nhánh chỉ trỏ vào một commit; "commit của nhánh" là mọi commit đi ngược được từ đó.</li>
        <li>Nhầm ours/theirs khi rebase: HEAD là main đang được xây lên, commit của bạn là "theirs".</li>
        <li>Giải conflict bằng cách chọn một bên cho nhanh, làm mất thay đổi của người kia. Luôn đọc cả hai và chạy test.</li>
        <li>
          Dùng <code>git push --force</code> trần. Thay bằng <code>--force-with-lease</code> (thêm <code>--force-if-includes</code> nếu IDE tự
          fetch).
        </li>
        <li>
          Nghĩ <code>git reset --hard</code> xoá vĩnh viễn. Commit vẫn còn trong reflog vài tuần; chỉ thay đổi <b>chưa commit</b> mới mất thật.
        </li>
        <li>Commit khổng lồ "update" trộn refactor, sửa lỗi và tính năng: không review được, không revert riêng được.</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`git log --graph --oneline --all       # vẽ đồ thị commit
git cat-file -p HEAD                  # xem object commit: tree, parent
git cat-file -p HEAD^{tree}           # xem tree: danh sách blob
cat .git/HEAD; cat .git/refs/heads/main
git merge-base main feature/x         # tổ tiên chung
git reflog                            # nhật ký HEAD, cứu commit
git diff --staged                     # staging khác commit trước thế nào
git config --global pull.rebase true  # pull = fetch + rebase (nhánh riêng)`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'git-basics',
  section: 'eng',
  order: 851,
  level: 'Fresher',
  title: 'Git: commit, branch, merge & rebase',
  short: 'Git',
  summary:
    'Git lưu lịch sử thành đồ thị các commit, branch chỉ là con trỏ: xem merge, rebase, conflict diễn ra thế nào và vì sao không rebase nhánh đã push dùng chung.',
  code: [{ name: FILE, lang: 'shell', source: SH, caption: 'Các lệnh git theo thứ tự trong mô phỏng' }],
  inputs: [
    {
      key: 'integrate',
      label: 'Cách tích hợp vào main',
      type: 'select',
      options: [
        { value: 'merge', label: 'merge' },
        { value: 'rebase', label: 'rebase rồi fast-forward' },
      ],
    },
    { key: 'mainMoved', label: 'main có commit mới sau khi tách nhánh', type: 'toggle', hint: 'Tắt để thấy fast-forward' },
    { key: 'conflict', label: 'Hai nhánh sửa cùng một dòng (conflict)', type: 'toggle' },
    { key: 'shared', label: 'Lan cũng push vào nhánh feature', type: 'toggle', hint: 'Bật cùng rebase để thấy force push làm mất commit' },
  ],
  defaults: { integrate: 'merge', mainMoved: true, conflict: true, shared: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'main / commit trên main' },
    { tone: 'dns', label: 'feature / commit của bạn' },
    { tone: 'net', label: 'origin, commit của Lan' },
    { tone: 'kernel', label: 'HEAD tách rời, merge commit' },
    { tone: 'danger', label: 'conflict, commit bị mất' },
  ],
};

export default lesson;
