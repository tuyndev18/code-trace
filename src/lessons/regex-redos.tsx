import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Slots, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Pat = 'bad' | 'fixed';
type Eng = 'backtrack' | 'linear';

const PATTERN: Record<Pat, string> = {
  bad: '^([a-zA-Z0-9]+\\.?)+@([a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}$',
  fixed: '^[a-zA-Z0-9]+(\\.[a-zA-Z0-9]+)*@([a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}$',
};

/** Giả định: mỗi bước của engine tốn ~5 ns trên một core server (chỉ để ước lượng bậc độ lớn). */
const NS_PER_STEP = 5;
/** Lưu lượng của pod: 200 request/giây. */
const RPS = 200;
/** Load balancer cắt request chờ quá 2 giây (504). */
const LB_TIMEOUT = 2;

function stepsFor(n: number, pat: Pat, eng: Eng) {
  if (eng === 'linear') return n * 8; // tập trạng thái sống ≤ ~8 trạng thái, đi qua chuỗi một lần
  if (pat === 'bad') return 2 ** n; // mọi cách chia n ký tự thành các nhóm
  return 3 * n; // nhả lại từng ký tự một, mỗi lần thất bại ngay
}
const secondsFor = (n: number, pat: Pat, eng: Eng) => (stepsFor(n, pat, eng) * NS_PER_STEP) / 1e9;

function fmtSteps(v: number) {
  if (v < 100_000) return v.toLocaleString('vi-VN');
  const e = Math.floor(Math.log10(v));
  return `${(v / 10 ** e).toFixed(1)}e${e}`;
}
function fmtTime(sec: number) {
  const ns = sec * 1e9;
  if (ns < 1000) return `${Math.max(1, Math.round(ns))} ns`;
  if (ns < 1e6) return `${(ns / 1e3).toFixed(1)} µs`;
  if (ns < 1e9) return `${(ns / 1e6).toFixed(ns < 1e7 ? 1 : 0)} ms`;
  return `${(ns / 1e9).toFixed(1)} s`;
}

/** Các cách chia n ký tự thành nhóm, theo đúng thứ tự engine backtracking thử (tham lam trước). */
function compositions(n: number): number[][] {
  if (n === 0) return [[]];
  const out: number[][] = [];
  for (let k = n; k >= 1; k--) for (const rest of compositions(n - k)) out.push([k, ...rest]);
  return out;
}
const splitText = (g: number[]) => g.map((k) => 'a'.repeat(k)).join('|');

interface Row {
  c: string[];
}

interface S {
  /** Chuỗi đang soi trong engine. */
  input: string;
  /** Cách chia hiện tại (độ dài từng nhóm), dùng ở pha soi chi tiết. */
  groups: number[];
  failAt: number | null;
  cursor: number | null;
  matched: boolean;
  info: string;
  tableTitle: string;
  tableHead: string[];
  rows: Row[];
  hl: number[];
  /** Các n đã hiện cột trên biểu đồ. */
  bars: number[];
  /** Hiện cột "sau khi sửa" bên cạnh. */
  compare: boolean;
  cpu: number;
  queued: number;
  timeouts: number;
  health: 'ok' | 'slow' | 'fail';
  patShown: Pat;
}

const SIGNUP: CodeFile['variants'] = {
  go: {
    file: 'signup.go',
    source: String.raw`// signup.go (net/http, Go 1.22)
// Go regexp là RE2: chạy automat, không backtracking → luôn O(n) «safe»
// Mẫu cũ ^([a-zA-Z0-9]+\.?)+@… chạy ở đây vẫn nhanh, nhưng mang sang Node/Java là bom «pattern»
var emailRe = regexp.MustCompile("^[a-zA-Z0-9]+(\\.[a-zA-Z0-9]+)*@([a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}$") «fixed»

func signup(w http.ResponseWriter, r *http.Request) { «route»
	var body struct{ Email string }
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	if len(body.Email) > 254 { // RFC 5321: địa chỉ tối đa 254 ký tự «len»
		http.Error(w, "email quá dài", http.StatusBadRequest) «len»
		return
	}
	if !emailRe.MatchString(body.Email) { «match»
		http.Error(w, "email không hợp lệ", http.StatusBadRequest) «match»
		return
	}
	if err := users.Create(r.Context(), body.Email); err != nil { «create»
		http.Error(w, "lỗi", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusCreated) «create»
}

func main() {
	http.HandleFunc("POST /signup", signup) «route»
	log.Fatal(http.ListenAndServe(":8080", nil))
}
`,
  },
  node: {
    file: 'signup.ts',
    source: String.raw`// signup.ts (express 4 + re2)
import express from "express";
import RE2 from "re2"; // binding Google RE2: không backtracking, O(n) «safe»
// const OLD = /^([a-zA-Z0-9]+\.?)+@([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/; // lồng lượng từ: 2^n bước «pattern»
const EMAIL = new RE2("^[a-zA-Z0-9]+(\\.[a-zA-Z0-9]+)*@([a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}$"); «fixed»

const app = express();
app.use(express.json({ limit: "4kb" }));

app.post("/signup", async (req, res) => { «route»
  const email = typeof req.body?.email === "string" ? req.body.email : "";
  if (email.length > 254) return res.status(400).json({ error: "email quá dài" }); «len»
  // RegExp của V8 chạy NGAY trên event loop: 5 giây backtracking = 5 giây không phục vụ ai
  if (!EMAIL.test(email)) return res.status(400).json({ error: "email không hợp lệ" }); «match»
  await users.create(email); «create»
  res.status(201).end(); «create»
});

app.listen(8080);
`,
  },
  java: {
    file: 'SignupController.java',
    source: String.raw`// SignupController.java (Spring Boot 3 + com.google.re2j:re2j)
import com.google.re2j.Pattern; // RE2/J: API giống java.util.regex nhưng O(n) «safe»

@RestController
class SignupController {
    // java.util.regex với ^([a-zA-Z0-9]+\.?)+@… là backtracking và KHÔNG có timeout «pattern»
    private static final Pattern EMAIL = Pattern.compile( «fixed»
        "^[a-zA-Z0-9]+(\\.[a-zA-Z0-9]+)*@([a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}$"); «fixed»
    private final UserService users;
    SignupController(UserService users) { this.users = users; }

    record SignupReq(String email) {}

    @PostMapping("/signup") «route»
    ResponseEntity<Void> signup(@RequestBody SignupReq req) { «route»
        String email = req.email() == null ? "" : req.email();
        if (email.length() > 254) return ResponseEntity.badRequest().build(); «len»
        if (!EMAIL.matcher(email).matches()) return ResponseEntity.badRequest().build(); «match»
        users.create(email); «create»
        return ResponseEntity.status(HttpStatus.CREATED).build(); «create»
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: String.raw`// Program.cs (ASP.NET Core minimal API, .NET 8)
using System.Text.RegularExpressions;

// NonBacktracking (.NET 7+) là engine tuyến tính; matchTimeout là lưới an toàn thứ hai «safe»
var emailRe = new Regex( «fixed»
    @"^[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*@([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$", «fixed»
    RegexOptions.NonBacktracking, TimeSpan.FromMilliseconds(50)); «safe»
// Mẫu cũ ^([a-zA-Z0-9]+\.?)+@… với engine mặc định (backtracking): 2^n bước «pattern»

var app = WebApplication.CreateBuilder(args).Build();
app.MapPost("/signup", async (SignupReq req, UserStore users) => { «route»
    var email = req.Email ?? "";
    if (email.Length > 254) return Results.BadRequest("email quá dài"); «len»
    try {
        if (!emailRe.IsMatch(email)) return Results.BadRequest("email không hợp lệ"); «match»
    } catch (RegexMatchTimeoutException) { «match»
        return Results.BadRequest("email không hợp lệ"); // quá 50 ms: coi như sai «match»
    }
    await users.CreateAsync(email); «create»
    return Results.StatusCode(201); «create»
});
app.Run();

record SignupReq(string? Email);
`,
  },
  rust: {
    file: 'main.rs',
    source: String.raw`// main.rs (axum 0.7, regex 1, sqlx)
use regex::Regex;
use std::sync::LazyLock;

// crate regex: automat hữu hạn, không backreference/lookaround → O(m·n) theo thiết kế «safe»
// Mẫu cũ ^([a-zA-Z0-9]+\.?)+@… ở đây vẫn tuyến tính, nhưng nên sửa cho dễ đọc «pattern»
static EMAIL: LazyLock<Regex> = LazyLock::new(|| { «fixed»
    Regex::new(r"^[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*@([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$").unwrap() «fixed»
});

#[derive(serde::Deserialize)]
struct SignupReq { email: String }

async fn signup(State(db): State<PgPool>, Json(req): Json<SignupReq>) -> StatusCode { «route»
    if req.email.len() > 254 { return StatusCode::BAD_REQUEST; } «len»
    if !EMAIL.is_match(&req.email) { return StatusCode::BAD_REQUEST; } «match»
    match users::create(&db, &req.email).await { «create»
        Ok(_) => StatusCode::CREATED, «create»
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}
// main: Router::new().route("/signup", post(signup)).with_state(pool) «route»
`,
  },
};

function build(inputs: Record<string, unknown>) {
  const n = Math.max(10, Math.min(30, Number(inputs.len ?? 30)));
  const pat: Pat = inputs.pattern === 'fixed' ? 'fixed' : 'bad';
  const eng: Eng = inputs.engine === 'linear' ? 'linear' : 'backtrack';
  const T = secondsFor(n, pat, eng);
  const steps = stepsFor(n, pat, eng);
  const severe = T >= 1;
  const mild = T >= 0.05 && T < 1;
  const evil = 'a'.repeat(n) + '!';

  const r = recorder<S>({
    input: 'an.nguyen@shop.vn',
    groups: [],
    failAt: null,
    cursor: null,
    matched: true,
    info: 'khớp sau 17 ký tự',
    tableTitle: 'Request gần đây',
    tableHead: ['request', 'thời gian', 'kết quả'],
    rows: [
      { c: ['POST /signup', '0,02 ms', '201'] },
      { c: ['GET /products', '8 ms', '200'] },
      { c: ['POST /cart', '12 ms', '200'] },
    ],
    hl: [0],
    bars: [],
    compare: false,
    cpu: 4,
    queued: 0,
    timeouts: 0,
    health: 'ok',
    patShown: pat,
  });

  /* ---------- Mở đầu ---------- */
  r.step({
    title: 'Endpoint đăng ký kiểm tra email bằng regex',
    note: (
      <>
        <p>
          API Node.js nhận <code>POST /signup</code>, kiểm tra email bằng một regex trước khi ghi DB. Với email bình thường như{' '}
          <code>an.nguyen@shop.vn</code>, regex chạy xong trong vài chục micro giây. Pod xử lý 200 request/giây, CPU nhàn rỗi.
        </p>
        <p>
          Mẫu đang dùng: <code>{PATTERN[pat]}</code>. Nhìn qua thì hợp lý: một hoặc nhiều “cụm chữ số, có thể kèm dấu chấm”, rồi{' '}
          <code>@</code>, rồi tên miền.
        </p>
      </>
    ),
    code: 'signup:@route,@fixed',
    log: log.app('POST /signup 201 0.02ms'),
  });

  r.step(
    {
      title: `Một request lạ: ${n} chữ "a" rồi dấu "!"`,
      note: (
        <>
          <p>
            Bot quét lỗ hổng (hoặc ai đó dán nhầm) gửi <code>{`{"email": "${'a'.repeat(Math.min(n, 12))}…!"}`}</code>: {n} chữ{' '}
            <code>a</code> và một ký tự không hợp lệ ở cuối, không có <code>@</code>. Chuỗi chỉ dài {n + 1} byte, nhỏ hơn mọi giới hạn body.
          </p>
          <p>
            Đáp án hiển nhiên là “không khớp”. Câu hỏi là engine mất bao lâu để <b>chứng minh</b> điều đó. Đây là ReDoS (Regular
            expression Denial of Service): đã từng làm sập cả một mạng CDN lớn và các trang hỏi đáp lớn trong vài chục phút, chỉ vì một
            regex.
          </p>
        </>
      ),
      code: 'signup:@match',
      log: log.warn(`POST /signup email="${'a'.repeat(Math.min(n, 8))}…!" (${n + 1} B)`),
    },
    (s) => {
      s.input = evil;
      s.matched = false;
      s.info = `${n + 1} ký tự, không có '@'`;
      s.rows = [{ c: ['POST /signup', '…', 'đang chạy'] }, ...s.rows.slice(1)];
      s.hl = [0];
    },
  );

  r.step(
    {
      title: pat === 'bad' ? 'Chỗ nguy hiểm: lượng từ lồng nhau' : 'Mẫu đã sửa: mỗi ký tự chỉ có một cách khớp',
      note:
        pat === 'bad' ? (
          <>
            <p>
              Phần đầu <code>([a-zA-Z0-9]+\.?)+</code> là một lượng từ <code>+</code> nằm trong một lượng từ <code>+</code> khác, và{' '}
              <code>\.?</code> lại tuỳ chọn. Vì thế chuỗi <code>aaaa</code> khớp được theo nhiều cách: một nhóm <code>aaaa</code>, hai nhóm{' '}
              <code>aaa|a</code>, <code>aa|aa</code>… Với n ký tự có 2<sup>n−1</sup> cách chia.
            </p>
            <p>
              Khi chuỗi khớp được, engine dừng ở cách đầu tiên nên không ai thấy vấn đề. Khi chuỗi <b>không</b> khớp, engine phải thử hết
              mọi cách trước khi dám trả lời “không”.
            </p>
          </>
        ) : (
          <>
            <p>
              Mẫu sửa <code>[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*</code> bắt buộc có dấu chấm giữa các cụm. Chuỗi <code>aaaa</code> chỉ có đúng một
              cách khớp phần này: một cụm duy nhất. Không còn nhập nhằng, nên không còn bùng nổ.
            </p>
            <p>Hai mẫu nhận gần như cùng một tập email (mẫu sửa còn chặn thêm dấu chấm ngay trước @, vốn sai chuẩn).</p>
          </>
        ),
      code: 'signup:@pattern,@fixed',
    },
    (s) => {
      s.info = pat === 'bad' ? `2^${n - 1} ≈ ${fmtSteps(2 ** (n - 1))} cách chia` : 'chỉ 1 cách chia phần trước @';
    },
  );

  r.step(
    {
      title: eng === 'backtrack' ? 'Engine backtracking: thử, sai thì quay lui' : 'Engine tuyến tính: đi qua chuỗi đúng một lần',
      note:
        eng === 'backtrack' ? (
          <>
            <p>
              Engine của V8 (Irregexp), <code>java.util.regex</code>, .NET mặc định, PCRE, Python <code>re</code> đều là{' '}
              <b>backtracking</b>: đi theo một nhánh (lượng từ tham lam ăn nhiều nhất có thể), mỗi lần có lựa chọn thì ghi một{' '}
              <i>điểm quay lui</i> lên ngăn xếp. Gặp ngõ cụt thì lấy điểm gần nhất ra và thử lựa chọn khác.
            </p>
            <p>
              Cách này hỗ trợ được backreference <code>\1</code>, lookbehind… nhưng trường hợp xấu nhất là thời gian mũ. Thu nhỏ về chuỗi{' '}
              <code>aaaa!</code> để xem từng lần thử.
            </p>
          </>
        ) : (
          <>
            <p>
              RE2, <code>regexp</code> của Go và crate <code>regex</code> của Rust biên dịch mẫu thành automat và chạy theo kiểu Thompson:
              giữ <b>tập mọi trạng thái đang sống</b> cùng lúc, đọc từng ký tự một lần, không bao giờ lùi lại.
            </p>
            <p>
              Các nhánh trùng nhau gộp thành một trạng thái, nên dù mẫu có lồng lượng từ, chi phí vẫn là O(m·n) (m: kích thước mẫu). Cái giá:
              không có backreference và lookaround. Thu nhỏ về <code>aaaa!</code> để xem.
            </p>
          </>
        ),
      code: 'signup:@safe,@match',
    },
    (s) => {
      s.input = 'aaaa!';
      s.groups = [];
      s.info = 'thu nhỏ: n = 4';
      s.tableTitle = eng === 'backtrack' ? 'Các lần thử của engine' : 'Tập trạng thái sống';
      s.tableHead = eng === 'backtrack' ? ['#', 'cách chia', 'kết quả'] : ['vị trí', 'ký tự', 'trạng thái sống'];
      s.rows = [];
      s.hl = [];
      s.cpu = 4;
    },
  );

  /* ---------- Soi chi tiết với aaaa! ---------- */
  if (eng === 'backtrack' && pat === 'bad') {
    const all = compositions(4);
    const show = (upto: number, s: S) => {
      s.rows = all.slice(0, upto).map((g, i) => ({ c: [String(i + 1), splitText(g), "✗ tại '!'"] }));
      if (s.rows.length > 7) s.rows = s.rows.slice(-7);
      s.hl = [s.rows.length - 1];
      s.groups = all[upto - 1];
      s.failAt = 4;
      s.info = `lần thử ${upto} / ${all.length}`;
    };
    r.step(
      {
        title: 'Lần thử 1: một nhóm ăn hết "aaaa"',
        note: (
          <p>
            <code>[a-zA-Z0-9]+</code> tham lam ăn cả 4 chữ a. <code>\.?</code> không thấy dấu chấm thì bỏ qua. Nhóm ngoài thử lặp thêm: hết
            chữ. Đến <code>@</code>: ký tự tiếp theo là <code>!</code>, sai. Engine chưa dám kết luận, vì còn các điểm quay lui trên ngăn xếp.
          </p>
        ),
        code: 'signup:@match',
        log: log.os('try [aaaa] → fail at "!"'),
      },
      (s) => show(1, s),
    );
    r.step(
      {
        title: 'Lần thử 2: nhả một chữ, tách thành "aaa|a"',
        note: (
          <p>
            Quay lui: nhóm đầu nhả lại một chữ (còn <code>aaa</code>), nhóm ngoài lặp lần nữa và ăn chữ <code>a</code> cuối. Vẫn tới{' '}
            <code>!</code> và vẫn sai. Đáp án không đổi, nhưng engine không biết điều đó: với nó, đây là một con đường mới.
          </p>
        ),
        code: 'signup:@pattern',
        log: log.os('try [aaa|a] → fail'),
      },
      (s) => show(2, s),
    );
    r.step(
      {
        title: 'Lần thử 3: "aa|aa", rồi còn nữa…',
        note: (
          <p>
            Mỗi điểm chia có hai lựa chọn: cắt hay không cắt. 3 khe giữa 4 chữ a cho 2³ = 8 cách. Chưa kể <code>\.?</code> ở mỗi nhóm cũng là
            một điểm quay lui (thử có chấm, rồi không chấm), nên số bước thật còn nhiều hơn.
          </p>
        ),
        code: 'signup:@pattern',
        log: log.os('try [aa|aa] → fail'),
      },
      (s) => show(3, s),
    );
    r.step(
      {
        title: 'Thử đủ 8 cách mới dám nói "không khớp"',
        note: (
          <>
            <p>
              Lần thử cuối là <code>a|a|a|a</code>. Hết điểm quay lui, engine trả về <code>false</code>. Với 4 ký tự: 8 lần thử. Với 5 ký tự:
              16. Mỗi chữ <code>a</code> thêm vào <b>nhân đôi</b> công việc.
            </p>
            <p className="muted">
              Engine chỉ xử lý các vị trí bắt đầu thử khớp. Mẫu có <code>^</code> nên chỉ có một vị trí bắt đầu; không có <code>^</code>,
              engine còn thử lại từ vị trí 1, 2, 3… và nhân thêm hệ số n.
            </p>
          </>
        ),
        code: 'signup:@match',
        log: log.warn('8 attempts for 4 chars → 2^(n-1)'),
      },
      (s) => show(8, s),
    );
  } else if (eng === 'backtrack') {
    r.step(
      {
        title: 'Lần thử 1: cụm đầu ăn hết "aaaa"',
        note: (
          <p>
            <code>[a-zA-Z0-9]+</code> ăn cả 4 chữ a. <code>(\.[a-zA-Z0-9]+)*</code> cần dấu chấm: không có, lặp 0 lần. Đến <code>@</code>: gặp{' '}
            <code>!</code>, sai. Quay lui: chỉ còn lựa chọn là nhả bớt ký tự của cụm đầu.
          </p>
        ),
        code: 'signup:@fixed,@match',
        log: log.os('try [aaaa] → fail at "!"'),
      },
      (s) => {
        s.rows = [{ c: ['1', 'aaaa', "✗ tại '!'"] }];
        s.hl = [0];
        s.groups = [4];
        s.failAt = 4;
        s.info = 'lần thử 1 / 4';
      },
    );
    r.step(
      {
        title: 'Nhả từng chữ: mỗi lần sai ngay ở ký tự kế',
        note: (
          <>
            <p>
              Cụm đầu còn <code>aaa</code>: ký tự kế là <code>a</code>, không phải <code>.</code> cũng không phải <code>@</code>, sai ngay.
              Tương tự với <code>aa</code>, <code>a</code>. Tổng cộng 4 lần thử cho 4 ký tự: <b>tuyến tính</b>.
            </p>
            <p>
              Vẫn là engine backtracking, nhưng mẫu không còn nhập nhằng: tại mỗi vị trí chỉ có một cách đi tiếp, nên quay lui không nhân
              lên.
            </p>
          </>
        ),
        code: 'signup:@fixed',
        log: log.ok('4 attempts for 4 chars → O(n)'),
      },
      (s) => {
        s.rows = [4, 3, 2, 1].map((k, i) => ({ c: [String(i + 1), 'a'.repeat(k), `✗ tại vị trí ${k}`] }));
        s.hl = [3];
        s.groups = [1];
        s.failAt = 1;
        s.info = 'lần thử 4 / 4';
      },
    );
  } else {
    const states = pat === 'bad' ? '{nhóm, ., lặp, @}' : '{cụm, ., @}';
    r.step(
      {
        title: 'Đọc "a" ở vị trí 0 và 1',
        note: (
          <p>
            Sau mỗi chữ <code>a</code>, automat có thể đang: tiếp tục cụm, chờ dấu chấm, bắt đầu nhóm mới, hoặc chờ <code>@</code>. Tất cả
            được giữ trong <b>một tập</b> {states}, cập nhật một lần cho mỗi ký tự. Không có ngăn xếp quay lui.
          </p>
        ),
        code: 'signup:@safe',
        log: log.os('pos 0..1: state set size ≤ 4'),
      },
      (s) => {
        s.cursor = 1;
        s.rows = [
          { c: ['0', 'a', states] },
          { c: ['1', 'a', states] },
        ];
        s.hl = [1];
        s.info = 'vị trí 1 / 4';
      },
    );
    r.step(
      {
        title: 'Vị trí 2, 3: tập trạng thái không phình ra',
        note: (
          <p>
            Hai cách chia <code>aa|aa</code> và <code>aaa|a</code> mà engine backtracking phải thử riêng thì ở đây rơi vào <b>cùng</b> trạng
            thái “đang trong một cụm”. Tập không lớn lên theo n, nên mỗi ký tự tốn một lượng việc cố định.
          </p>
        ),
        code: 'signup:@safe,@match',
        log: log.os('pos 2..3: same state set'),
      },
      (s) => {
        s.cursor = 3;
        s.rows = [0, 1, 2, 3].map((i) => ({ c: [String(i), 'a', states] }));
        s.hl = [3];
        s.info = 'vị trí 3 / 4';
      },
    );
    r.step(
      {
        title: 'Gặp "!": tập rỗng, trả lời "không khớp"',
        note: (
          <p>
            Không trạng thái nào chấp nhận <code>!</code>: tập trạng thái rỗng, engine dừng và trả về <code>false</code> sau đúng 5 ký tự.
            Đây là lý do Go và Rust miễn nhiễm ReDoS theo thiết kế: thời gian bị chặn bởi O(m·n), không phụ thuộc mẫu viết khéo hay vụng.
          </p>
        ),
        code: 'signup:@match',
        log: log.ok('pos 4 "!": state set = ∅ → false'),
      },
      (s) => {
        s.cursor = 4;
        s.failAt = 4;
        s.rows = [...[0, 1, 2, 3].map((i) => ({ c: [String(i), 'a', states] })), { c: ['4', '!', '∅ (rỗng)'] }];
        s.hl = [4];
        s.info = 'dừng ở vị trí 4';
      },
    );
  }

  /* ---------- Phóng to: n thật ---------- */
  r.step(
    {
      title: 'Phóng to: n = 10, 15, 20',
      note: (
        <>
          <p>
            Quay lại chuỗi thật. Biểu đồ dùng <b>thang log</b>: mỗi vạch là gấp 1.000 lần. Ước lượng với giả định ~{NS_PER_STEP} ns mỗi bước
            trên một core server (số đo thật phụ thuộc máy, nhưng hình dạng đường cong thì không).
          </p>
          <p>
            {eng === 'backtrack' && pat === 'bad'
              ? `n = 20 đã là ${fmtSteps(2 ** 20)} bước, khoảng ${fmtTime(secondsFor(20, pat, eng))}: vẫn “chạy được”, nên test với input ngắn không bắt được lỗi.`
              : `Số bước tăng đều theo n: n = 20 chỉ cần ${fmtSteps(stepsFor(20, pat, eng))} bước, khoảng ${fmtTime(secondsFor(20, pat, eng))}.`}
          </p>
        </>
      ),
      code: 'signup:@match',
      log: log.os(`n=20: ${fmtSteps(stepsFor(20, pat, eng))} steps ≈ ${fmtTime(secondsFor(20, pat, eng))}`),
    },
    (s) => {
      s.input = 'a'.repeat(20) + '!';
      s.groups = [];
      s.failAt = null;
      s.cursor = null;
      s.bars = [10, 15, 20];
      s.info = `n = 20: ${fmtSteps(stepsFor(20, pat, eng))} bước`;
      s.tableTitle = 'Chi phí theo độ dài input';
      s.tableHead = ['n', 'số bước', 'thời gian'];
      s.rows = [10, 15, 20].map((k) => ({ c: [String(k), fmtSteps(stepsFor(k, pat, eng)), fmtTime(secondsFor(k, pat, eng))] }));
      s.hl = [2];
    },
  );

  const barsAll = [...new Set([10, 15, 20, 25, 30, n])].sort((a, b) => a - b);
  r.step(
    {
      title: `n = ${n}: ${fmtSteps(steps)} bước ≈ ${fmtTime(T)}`,
      note: (
        <>
          {eng === 'backtrack' && pat === 'bad' ? (
            <p>
              Từ 20 lên 30 ký tự, thời gian nhân 2<sup>10</sup> ≈ 1.000 lần. Chuỗi {n + 1} byte giữ một core trong{' '}
              <b>{fmtTime(T)}</b>. Kẻ tấn công không cần botnet: chỉ cần biết độ dài nào làm bạn đau.
            </p>
          ) : (
            <p>
              Với {n} ký tự: <b>{fmtSteps(steps)}</b> bước, khoảng <b>{fmtTime(T)}</b>.{' '}
              {pat === 'bad'
                ? 'Mẫu vẫn lồng lượng từ, nhưng engine tuyến tính không quan tâm: chi phí chỉ tỉ lệ với độ dài chuỗi.'
                : 'Mẫu không nhập nhằng nên kể cả engine backtracking cũng chỉ tốn thời gian tuyến tính.'}
            </p>
          )}
          <p className="muted">Thử đổi “Độ dài input” và “Engine” trong Inputs để thấy đường cong đổi hình.</p>
        </>
      ),
      code: 'signup:@match',
      log: severe ? log.warn(`regex.test() blocked ${fmtTime(T)}`) : log.ok(`regex.test() ${fmtTime(T)}`),
    },
    (s) => {
      s.input = evil;
      s.bars = barsAll;
      s.info = `n = ${n}: ${fmtSteps(steps)} bước`;
      s.rows = barsAll.map((k) => ({ c: [String(k), fmtSteps(stepsFor(k, pat, eng)), fmtTime(secondsFor(k, pat, eng))] }));
      s.hl = [barsAll.indexOf(n)];
    },
  );

  /* ---------- Event loop ---------- */
  const queued = Math.round(RPS * T);
  const timeouts = T > LB_TIMEOUT ? Math.round(RPS * (T - LB_TIMEOUT)) : 0;
  const arrivals = [0.2, 0.9, 1.7, 2.6, 3.8, 5.0];
  const reqRows = (): Row[] => {
    const names = ['GET /products', 'POST /cart', 'GET /healthz', 'POST /login', 'GET /orders', 'GET /products'];
    const rows = arrivals
      .map((a, i) => ({ a, name: names[i] }))
      .filter((x) => x.a < T)
      .map((x) => {
        const w = T - x.a;
        return { c: [x.name, `chờ ${w.toFixed(1)} s`, w > LB_TIMEOUT ? '504 (LB)' : 'chậm'] };
      });
    return rows.length ? rows : [{ c: ['GET /products', fmtTime(T + 0.008), '200'] }];
  };
  r.step(
    {
      title: severe || mild ? 'Event loop bị giữ: mọi request khác phải xếp hàng' : 'Event loop gần như không cảm nhận được',
      note:
        severe || mild ? (
          <>
            <p>
              Node chạy mọi callback JavaScript trên <b>một luồng</b>. <code>regex.test()</code> là code đồng bộ: trong {fmtTime(T)} đó event
              loop không quay lại lấy việc mới. Kết nối vẫn được kernel nhận vào backlog, nhưng không ai đọc. Với {RPS} request/giây, khoảng{' '}
              <b>{queued.toLocaleString('vi-VN')}</b> request dồn lại sau một request độc.
            </p>
            <p>
              CPU của pod chỉ báo 1 core 100%, phần còn lại rảnh: dashboard “CPU trung bình” có thể chỉ ~25% trên máy 4 core, rất dễ bỏ qua.
            </p>
          </>
        ) : (
          <p>
            Regex xong trong {fmtTime(T)}, event loop quay lại ngay. Các request khác không thấy khác biệt. Ngay cả 1.000 request độc mỗi giây
            cũng chỉ tốn {fmtTime(T * 1000)} CPU mỗi giây.
          </p>
        ),
      code: 'signup:@match',
      log:
        severe || mild
          ? log.warn(`event loop lag ${fmtTime(T)}, ${queued} req queued`)
          : log.ok(`event loop lag < 1 ms`),
    },
    (s) => {
      s.cpu = severe || mild ? 100 : 5;
      s.queued = queued;
      s.health = severe ? 'slow' : 'ok';
      s.tableTitle = 'Request khác trong lúc đó';
      s.tableHead = ['request', 'đã chờ', 'kết quả'];
      s.rows = reqRows().map((row) => ({ c: [row.c[0], row.c[1], severe || mild ? row.c[2] : '200'] }));
      s.hl = [];
      s.info = severe || mild ? `CPU bận ${fmtTime(T)}` : `xong sau ${fmtTime(T)}`;
    },
  );

  r.step(
    {
      title: severe ? 'Timeout dây chuyền: 504, health check trượt' : mild ? 'p99 tăng vọt dù không ai timeout' : 'Không có hiệu ứng dây chuyền',
      note: severe ? (
        <>
          <p>
            Load balancer cắt các request chờ quá {LB_TIMEOUT} s: khoảng <b>{timeouts.toLocaleString('vi-VN')}</b> lỗi 504 cho người dùng
            không liên quan gì tới email kia. <code>/healthz</code> cũng xếp hàng: probe của Kubernetes trượt, pod bị đánh dấu không sẵn sàng
            hoặc bị khởi động lại.
          </p>
          <p>
            Client tự retry làm hàng đợi dài thêm. Trên log chỉ thấy “timeout” rải khắp mọi endpoint, không có stack trace nào chỉ vào regex.
          </p>
        </>
      ) : mild ? (
        <p>
          Mỗi request độc giữ event loop {fmtTime(T)}: những request đến cùng lúc bị cộng thêm chừng ấy độ trễ. Chưa ai timeout, nhưng p99 nhảy
          từ ~20 ms lên hàng trăm ms. Gửi vài chục request độc mỗi giây là đủ chiếm trọn một core.
        </p>
      ) : (
        <p>Không request nào chậm đi. Đây là trạng thái bạn muốn đạt: chi phí của mỗi request bị chặn trên bởi độ dài input.</p>
      ),
      code: 'signup:@route',
      log: severe ? [log.warn(`${timeouts} × 504 Gateway Timeout`), log.warn('readiness probe failed: timeout 1s')] : log.ok('p99 ổn định'),
    },
    (s) => {
      s.timeouts = timeouts;
      s.health = severe ? 'fail' : s.health;
    },
  );

  const perCore = T > 0 ? 1 / T : Infinity;
  r.step(
    {
      title: 'Cái giá của kẻ tấn công so với của bạn',
      note: (
        <>
          <p>
            Để giữ một core bận liên tục cần khoảng <b>{perCore >= 1000 ? 'hơn 1.000' : perCore.toFixed(perCore < 1 ? 2 : 0)}</b>{' '}
            request độc mỗi giây. Với 8 pod Node (8 event loop), con số là {perCore >= 1000 ? 'hơn 8.000' : (perCore * 8).toFixed(perCore < 1 ? 1 : 0)}{' '}
            request/giây.
          </p>
          <p>
            {severe
              ? 'Chưa tới 2 request mỗi giây đánh sập cả cụm. Rate limit theo IP thông thường (100 req/phút) không chặn được, vì kẻ tấn công vốn không cần nhiều request.'
              : mild
                ? 'Rate limit giúp được phần nào, nhưng gốc rễ vẫn là đường cong mũ: chỉ cần ai đó gửi chuỗi dài thêm vài ký tự.'
                : 'Bất cân xứng đã biến mất: muốn làm bận server, kẻ tấn công phải gửi lượng việc tương xứng.'}
          </p>
        </>
      ),
      code: 'signup:@len,@match',
      log: log.app(`attacker cost: ${perCore >= 1000 ? '>1000' : perCore.toFixed(2)} req/s per core`),
    },
    (s) => {
      s.info = `1 core bận cần ${perCore >= 1000 ? '>1000' : perCore.toFixed(2)} req/s`;
    },
  );

  /* ---------- Phòng thủ ---------- */
  const fixRows: Row[] = [];
  const addFix = (s: S, c: string[]) => {
    fixRows.push({ c });
    s.rows = fixRows.map((x) => ({ c: [...x.c] }));
    s.hl = [s.rows.length - 1];
  };
  r.step(
    {
      title: 'Phòng thủ 1: viết lại mẫu cho hết nhập nhằng',
      note: (
        <>
          <p>
            Quy tắc: không đặt lượng từ trong lượng từ khi hai lớp khớp được cùng ký tự (<code>(a+)+</code>, <code>(\w+\s?)*</code>,{' '}
            <code>(a|a)*</code>, <code>(.*,)*</code>). Viết sao cho mỗi ký tự chỉ thuộc về đúng một chỗ: dùng ký tự phân cách bắt buộc,{' '}
            <code>[^,]*</code> thay cho <code>.*</code>.
          </p>
          <p>
            Biểu đồ giờ có thêm cột xanh: cùng engine, mẫu đã sửa. Ở n = {n}: {fmtTime(secondsFor(n, 'fixed', eng))} thay vì {fmtTime(T)}.
          </p>
        </>
      ),
      code: 'signup:@pattern,@fixed',
      log: log.ok(`fixed pattern: ${fmtSteps(stepsFor(n, 'fixed', eng))} steps`),
    },
    (s) => {
      s.compare = true;
      s.patShown = 'fixed';
      s.cpu = 5;
      s.queued = 0;
      s.timeouts = 0;
      s.health = 'ok';
      s.tableTitle = 'Lớp phòng thủ';
      s.tableHead = ['biện pháp', 'chặn 2^n?'];
      addFix(s, ['viết lại mẫu', 'có']);
      s.info = `sau sửa: ${fmtTime(secondsFor(n, 'fixed', eng))}`;
    },
  );

  r.step(
    {
      title: 'Phòng thủ 2: giới hạn độ dài trước khi match',
      note: (
        <>
          <p>
            Email hợp lệ dài tối đa 254 ký tự, nên kiểm tra <code>length &gt; 254</code> trước, và giới hạn cả body (4 KB). Rẻ, nên làm ở mọi
            regex chạy trên input người dùng.
          </p>
          <p>
            Nhưng đừng nhầm: với mẫu mũ, 254 không cứu được gì, vì 2<sup>30</sup> đã là vài giây. Giới hạn độ dài chỉ chặn được các mẫu{' '}
            <b>đa thức</b> (O(n²), O(n³), ví dụ <code>\s*,\s*$</code> trên chuỗi toàn dấu cách): 254² chỉ là 64 nghìn bước.
          </p>
        </>
      ),
      code: 'signup:@len',
      log: log.app('reject email.length > 254 → 400'),
    },
    (s) => addFix(s, ['giới hạn 254 ký tự', 'không, chỉ O(n²)']),
  );

  r.step(
    {
      title: 'Phòng thủ 3: engine tuyến tính hoặc timeout',
      note: (
        <>
          <p>
            Go <code>regexp</code> và Rust <code>regex</code> an toàn theo thiết kế. Node: package <code>re2</code>. Java:{' '}
            <code>com.google.re2j</code>, vì <code>java.util.regex</code> <b>không có timeout</b>. .NET:{' '}
            <code>RegexOptions.NonBacktracking</code> hoặc tham số <code>matchTimeout</code>, sẽ ném <code>RegexMatchTimeoutException</code>.
          </p>
          <p>
            Timeout chỉ giới hạn thiệt hại: mỗi request độc vẫn đốt 50 ms CPU. Engine tuyến tính thì đổi lại mất backreference và lookaround;
            đa số regex validate không cần chúng.
          </p>
        </>
      ),
      code: 'signup:@safe',
      log: log.ok('RE2: O(n) guaranteed'),
    },
    (s) => addFix(s, ['RE2 / NonBacktracking', 'có']),
  );

  r.step(
    {
      title: 'Phòng thủ 4: bắt trong CI, trước khi lên production',
      note: (
        <>
          <p>
            Thêm unit test “input độc”: <code>"a".repeat(50) + "!"</code> phải bị từ chối trong &lt; 10 ms. Test này chạy với mẫu mũ sẽ treo
            cả CI, đúng thứ bạn muốn thấy.
          </p>
          <p>
            Chạy công cụ phân tích tĩnh: CodeQL (truy vấn <code>js/redos</code>, <code>js/polynomial-redos</code>), Semgrep, hoặc{' '}
            <code>recheck</code> để tự sinh chuỗi tấn công cho từng regex. Soát cả regex trong cấu hình (route của gateway, rule WAF, filter
            log), không chỉ trong code.
          </p>
        </>
      ),
      code: 'signup:@fixed,@match',
      log: log.app('ci: redos-check 42 regexes, 0 vulnerable'),
    },
    (s) => addFix(s, ['test input độc + CodeQL', 'phát hiện sớm']),
  );

  r.step(
    {
      title: 'Phòng thủ 5: giám sát để tìm ra nhanh',
      note: (
        <>
          <p>
            Metric quan trọng nhất với Node là <b>event loop lag</b> (<code>perf_hooks.monitorEventLoopDelay</code>), không phải CPU trung
            bình. Báo động khi p99 lag &gt; 100 ms.
          </p>
          <p>
            Khi sự cố xảy ra, chụp CPU profile (<code>node --cpu-prof</code>, <code>0x</code>, async-profiler cho Java): flame graph sẽ có một
            cột rất rộng trong <code>RegExp</code> / <code>Pattern$Loop.match</code>. Log độ dài input (không log nội dung) giúp tìm ra request
            gây ra.
          </p>
        </>
      ),
      code: 'signup:@route',
      log: log.app('alert: eventloop_lag_p99 > 100ms'),
    },
    (s) => addFix(s, ['event loop lag + profile', 'tìm ra nhanh']),
  );

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Engine backtracking + mẫu nhập nhằng (lượng từ lồng nhau, nhánh <code>|</code> chồng lấn) = thời gian <b>2<sup>n</sup></b> khi chuỗi
          không khớp. Một request vài chục byte giữ một core vài giây; trên Node, đó là toàn bộ server.
        </p>
        <p>
          Phòng: mẫu không nhập nhằng, giới hạn độ dài, engine tuyến tính (RE2/Go/Rust) hoặc timeout (.NET), test input độc trong CI, theo dõi
          event loop lag. Thử đổi <b>Engine</b> sang tuyến tính, hoặc <b>Mẫu</b> sang bản đã sửa, rồi chạy lại.
        </p>
      </>
    ),
    code: 'signup:@safe,@len,@match',
    log: log.ok('done'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CHART = { x: 20, y: 282, w: 560, h: 250, base: 470, maxH: 150, left: 74, right: 570 };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const n = Math.max(10, Math.min(30, Number(inputs.len ?? 30)));
  const pat: Pat = inputs.pattern === 'fixed' ? 'fixed' : 'bad';
  const eng: Eng = inputs.engine === 'linear' ? 'linear' : 'backtrack';
  const shown = s.patShown;

  // Ô ký tự
  const chars = [...s.input];
  const cw = Math.min(40, Math.floor(560 / chars.length));
  const cx0 = 40;
  const cy = 128;
  let gStart = 0;
  const groupRects = s.groups.map((len, i) => {
    const r = { x: cx0 + gStart * cw + 2, w: len * cw - 4, tone: (i % 2 === 0 ? 'app' : 'dns') as Tone };
    gStart += len;
    return r;
  });

  // Biểu đồ
  const hOf = (v: number) => Math.max(3, (Math.log10(Math.max(1, v)) / 10) * CHART.maxH);
  const slot = s.bars.length ? (CHART.right - CHART.left) / Math.max(s.bars.length, 5) : 0;

  const lagTone: Tone = s.cpu >= 100 ? 'danger' : 'ok';
  const extra = Math.max(0, s.queued - 6);

  return (
    <Stage label="Mô phỏng ReDoS: regex backtracking làm treo event loop">
      <Label x={20} y={28} size={16} weight={700}>
        POST /signup · kiểm tra email bằng regex
      </Label>
      <Pill x={940 - (eng === 'linear' ? 150 : 175)} y={13} text={eng === 'linear' ? 'engine: tuyến tính' : 'engine: backtracking'} tone={eng === 'linear' ? 'ok' : 'danger'} />
      <Label x={20} y={54} size={12} mono tone={shown === 'bad' ? 'danger' : 'ok'}>
        {PATTERN[shown]}
      </Label>

      {/* Engine */}
      <Box
        x={20}
        y={66}
        w={600}
        h={196}
        title={eng === 'linear' ? 'Regex engine: tuyến tính (RE2)' : 'Regex engine: backtracking'}
        sub={eng === 'linear' ? 'tập trạng thái, không quay lui' : 'thử từng nhánh, sai thì quay lui'}
        tone={eng === 'linear' ? 'ok' : pat === 'bad' && shown === 'bad' ? 'danger' : 'app'}
      >
        <g />
      </Box>
      {chars.map((ch, i) => {
        const fail = s.failAt === i;
        const cur = s.cursor === i;
        return (
          <g key={`c${i}`} className={`tone-${fail ? 'danger' : cur ? 'net' : 'muted'}`}>
            <rect
              x={cx0 + i * cw + 1}
              y={cy}
              width={cw - 2}
              height={30}
              rx={4}
              style={{ fill: fail || cur ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: fail || cur ? 2 : 1 }}
            />
            <text x={cx0 + i * cw + cw / 2} y={cy + 20} textAnchor="middle" fontSize={cw < 22 ? 11 : 14} className="mono">
              {ch}
            </text>
          </g>
        );
      })}
      {groupRects.map((g, i) => (
        <rect
          key={`g${i}`}
          x={g.x}
          y={cy + 36}
          width={Math.max(4, g.w)}
          height={8}
          rx={3}
          className={`tone-${g.tone}`}
          style={{ fill: 'var(--tone)', opacity: 0.75 }}
        />
      ))}
      {s.cursor !== null && (
        <text x={cx0 + s.cursor * cw + cw / 2} y={cy + 56} textAnchor="middle" fontSize={13} className="mono tone-net tone-text label">
          ▲
        </text>
      )}
      <Label x={40} y={236} size={14} mono tone={s.matched ? 'ok' : s.failAt !== null ? 'danger' : undefined}>
        {s.info}
      </Label>

      {/* Event loop */}
      <Box x={640} y={66} w={300} h={196} title="Node.js: 1 luồng event loop" sub="pod api-3 · 200 req/s" tone={s.cpu >= 100 ? 'danger' : 'kernel'}>
        <g />
      </Box>
      <Label x={654} y={130} size={13}>
        CPU
      </Label>
      <rect x={690} y={119} width={190} height={14} rx={4} style={{ fill: 'transparent', stroke: 'var(--line-2)' }} />
      <rect
        x={690}
        y={119}
        width={(190 * s.cpu) / 100}
        height={14}
        rx={4}
        className={`tone-${lagTone}`}
        style={{ fill: 'var(--tone)', opacity: 0.7, transition: 'width var(--dur)' }}
      />
      <Label x={926} y={131} size={12} mono anchor="end">
        {`${s.cpu}%`}
      </Label>
      <Slots
        x={654}
        y={168}
        slotW={30}
        slotH={24}
        capacity={6}
        tone="kernel"
        label="hàng đợi chờ event loop"
        items={Array.from({ length: Math.min(6, s.queued) }).map((_, i) => ({ id: `q${i}`, text: `r${i + 1}`, tone: 'kernel' as Tone }))}
      />
      {extra > 0 && (
        <Label x={862} y={185} size={12} mono tone="danger">
          {`+${extra > 9999 ? `${Math.round(extra / 1000)}k` : extra}`}
        </Label>
      )}
      <Pill
        x={654}
        y={204}
        text={s.health === 'ok' ? 'healthz: OK' : s.health === 'slow' ? 'healthz: chậm' : 'healthz: FAIL'}
        tone={s.health === 'ok' ? 'ok' : 'danger'}
      />
      <Label x={926} y={246} size={12} mono anchor="end" tone={s.timeouts ? 'danger' : 'muted'}>
        {`504: ${s.timeouts.toLocaleString('vi-VN')}`}
      </Label>

      {/* Biểu đồ */}
      <Label x={CHART.x} y={CHART.y + 14} size={14} weight={600}>
        Số bước theo độ dài input (thang log)
      </Label>
      {[3, 6, 9].map((e) => {
        const y = CHART.base - (e / 10) * CHART.maxH;
        return (
          <g key={`gl${e}`}>
            <line x1={CHART.left - 4} x2={CHART.right} y1={y} y2={y} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 4' }} />
            <text x={CHART.left - 8} y={y + 4} textAnchor="end" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
              {`1e${e}`}
            </text>
          </g>
        );
      })}
      <line x1={CHART.left - 4} x2={CHART.right} y1={CHART.base} y2={CHART.base} style={{ stroke: 'var(--line-2)' }} />
      {s.bars.map((k, i) => {
        const cxb = CHART.left + slot * (i + 0.5);
        const before = stepsFor(k, pat, eng);
        const after = stepsFor(k, 'fixed', eng);
        const hb = hOf(before);
        const sel = k === n;
        const bw = s.compare ? 18 : 34;
        return (
          <g key={`b${k}`}>
            <rect
              x={s.compare ? cxb - bw - 1 : cxb - bw / 2}
              y={CHART.base - hb}
              width={bw}
              height={hb}
              rx={3}
              className={`tone-${pat === 'bad' && eng === 'backtrack' ? 'danger' : 'app'}`}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: sel ? 2.5 : 1.2, transition: 'all var(--dur)' }}
            />
            {s.compare && (
              <rect
                x={cxb + 1}
                y={CHART.base - hOf(after)}
                width={bw}
                height={hOf(after)}
                rx={3}
                className="tone-ok"
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: sel ? 2.5 : 1.2 }}
              />
            )}
            {!s.compare && (
              <text x={cxb} y={CHART.base - hb - 6} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
                {fmtSteps(before)}
              </text>
            )}
            <text x={cxb} y={CHART.base + 15} textAnchor="middle" fontSize={11} fontWeight={sel ? 700 : 400} className="mono">
              {`n=${k}`}
            </text>
            {!s.compare && (
              <text x={cxb} y={CHART.base + 30} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
                {fmtTime(secondsFor(k, pat, eng))}
              </text>
            )}
          </g>
        );
      })}
      {s.compare && (
        <Label x={CHART.left} y={CHART.base + 34} size={12} mono>
          {`n=${n}: trước ${fmtTime(secondsFor(n, pat, eng))} · sau ${fmtTime(secondsFor(n, 'fixed', eng))}`}
        </Label>
      )}

      {/* Bảng */}
      <Html x={600} y={282} w={340} h={250}>
        <MiniTable
          title={s.tableTitle}
          tone={s.tableTitle === 'Lớp phòng thủ' ? 'ok' : 'muted'}
          head={s.tableHead}
          rows={s.rows.map((row) => row.c)}
          highlight={s.hl}
        />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần biết ReDoS?</h2>
      <p>
        Regex có mặt ở khắp backend: validate email, số điện thoại, parse header, route của gateway, rule WAF, filter log. Đa số chạy trên{' '}
        <b>input do người dùng kiểm soát</b>. Với engine backtracking (V8/Node, Java, .NET mặc định, PCRE, Python, Ruby), một mẫu viết vụng có
        thể tốn thời gian <b>mũ</b> theo độ dài chuỗi. Vài chục byte đủ giữ một core nhiều giây. Trên Node, một core bận nghĩa là{' '}
        <a href="#/lesson/event-loop">event loop</a> bị chặn và cả server ngừng phục vụ.
      </p>
      <p>
        Đã có những sự cố lớn kiểu này: một rule WAF mới đẩy CPU toàn mạng CDN lên 100% trong khoảng nửa giờ; một trang hỏi đáp lớn sập vì
        regex cắt khoảng trắng gặp bài viết có hàng chục nghìn dấu cách. Không cần tấn công có chủ đích: dữ liệu “lạ” tự nhiên cũng đủ.
      </p>

      <h2>Cách engine backtracking chạy</h2>
      <p>
        Engine đi theo một nhánh, lượng từ tham lam ăn nhiều nhất có thể, mỗi lựa chọn để lại một điểm quay lui. Gặp ngõ cụt, nó lùi về
        điểm gần nhất và thử lựa chọn khác. Chuỗi khớp thì dừng sớm; chuỗi <b>không</b> khớp thì phải thử hết. Nếu mẫu cho phép cùng một đoạn
        chuỗi khớp theo nhiều cách (nhập nhằng), số cách nhân lên theo từng ký tự: <code>(a+)+</code> trên n chữ a có 2<sup>n−1</sup> cách
        chia.
      </p>
      <p>
        Engine tuyến tính (Thompson NFA / DFA lười: RE2, Go <code>regexp</code>, Rust <code>regex</code>, .NET <code>NonBacktracking</code>)
        giữ tập mọi trạng thái đang sống, đọc mỗi ký tự một lần: O(m·n). Đổi lại không hỗ trợ backreference (<code>\1</code>) và lookaround.
        Xem thêm cách đánh giá độ phức tạp ở <a href="#/lesson/big-o">Big-O</a>.
      </p>

      <h2>Mẫu nào nguy hiểm</h2>
      <table>
        <thead>
          <tr>
            <th>Mẫu</th>
            <th>Chuỗi độc</th>
            <th>Độ phức tạp (backtracking)</th>
            <th>Viết lại</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>^(a+)+$</code>, <code>^([\w]+\.?)+@</code>
            </td>
            <td>aaaa…!</td>
            <td>O(2ⁿ)</td>
            <td>
              <code>^\w+(\.\w+)*@</code>
            </td>
          </tr>
          <tr>
            <td>
              <code>^(\w|\d)+$</code>
            </td>
            <td>1111…!</td>
            <td>O(2ⁿ): hai nhánh chồng lấn</td>
            <td>
              <code>^\w+$</code>
            </td>
          </tr>
          <tr>
            <td>
              <code>\s*,\s*$</code>, <code>.*a.*b</code>
            </td>
            <td>nhiều dấu cách, không có dấu phẩy</td>
            <td>O(n²) (không neo ^ nên thử từ mọi vị trí)</td>
            <td>
              cắt chuỗi bằng code, <code>[^,]*</code>
            </td>
          </tr>
          <tr>
            <td>
              <code>^(.*,)*$</code> (parse CSV)
            </td>
            <td>a,a,a,…!</td>
            <td>O(2ⁿ)</td>
            <td>
              <code>^([^,]*,)*[^,]*$</code>
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Dấu hiệu nhận biết: lượng từ (<code>+ * {'{n,}'}</code>) bao quanh một nhóm mà bên trong cũng có lượng từ, hoặc các nhánh{' '}
        <code>|</code> khớp được cùng ký tự, mà phía sau còn một điều kiện có thể thất bại.
      </p>

      <h2>Phòng thủ theo ngôn ngữ</h2>
      <table>
        <thead>
          <tr>
            <th>Nền tảng</th>
            <th>Engine mặc định</th>
            <th>Cách an toàn</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Go</td>
            <td>RE2 (tuyến tính)</td>
            <td>An toàn theo thiết kế; vẫn giới hạn độ dài để chặn tốn bộ nhớ</td>
          </tr>
          <tr>
            <td>Rust</td>
            <td>crate regex (tuyến tính)</td>
            <td>An toàn theo thiết kế; crate fancy-regex (có backreference) thì không</td>
          </tr>
          <tr>
            <td>Node.js</td>
            <td>V8 Irregexp (backtracking)</td>
            <td>Package re2; không có timeout cho RegExp; chạy việc nặng trong worker thread nếu bắt buộc</td>
          </tr>
          <tr>
            <td>Java</td>
            <td>java.util.regex (backtracking)</td>
            <td>RE2/J; không có timeout, nên giới hạn độ dài + mẫu possessive (<code>a++</code>) hoặc atomic (<code>(?&gt;…)</code>)</td>
          </tr>
          <tr>
            <td>C# / .NET</td>
            <td>Backtracking</td>
            <td>
              <code>RegexOptions.NonBacktracking</code> (.NET 7+), <code>matchTimeout</code> trong constructor, hoặc mặc định toàn tiến trình
              qua <code>REGEX_DEFAULT_MATCH_TIMEOUT</code>
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          “Đã giới hạn 254 ký tự là đủ”: chỉ đủ cho mẫu đa thức. Mẫu mũ đã chết ở 30 ký tự.
        </li>
        <li>“Test pass với input mẫu”: input khớp luôn nhanh. Phải test chuỗi gần khớp rồi hỏng ở cuối.</li>
        <li>“Rate limit sẽ chặn”: kẻ tấn công chỉ cần vài request mỗi giây, thấp hơn mọi ngưỡng rate limit hợp lý.</li>
        <li>
          “Chạy regex trong <code>Promise</code> là không chặn”: Promise không tạo luồng mới, regex vẫn chạy trên event loop.
        </li>
        <li>Chỉ soát code mà quên regex trong cấu hình: route gateway, rule WAF, filter log, rule cảnh báo.</li>
        <li>Copy regex email “đầy đủ RFC” dài 6.000 ký tự từ Internet. Validate email tốt nhất là regex đơn giản + gửi mail xác nhận.</li>
      </ul>

      <h2>Tự kiểm chứng</h2>
      <pre>
        <code>{`# đo thời gian với n tăng dần: thấy nhân đôi mỗi ký tự
for n in 20 22 24 26; do
  node -e "const s='a'.repeat($n)+'!'; const t=performance.now();
  /^([a-zA-Z0-9]+\\.?)+@x\\.com$/.test(s); console.log($n, (performance.now()-t).toFixed(1),'ms')"
done

# CPU profile khi đang bị treo
node --cpu-prof server.js          # mở .cpuprofile bằng Chrome DevTools
# Java: async-profiler -e cpu -d 30 -p <pid>  → tìm Pattern$Loop.match`}</code>
      </pre>
      <p>
        Thêm metric event loop lag (<code>perf_hooks.monitorEventLoopDelay</code>) và cảnh báo p99. Xem cách đọc flame graph ở{' '}
        <a href="#/lesson/profiling">Profiling</a>.
      </p>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>Tách validate thành hàm thuần có test “input độc” cho từng regex; chạy CodeQL/Semgrep trong CI.</li>
        <li>Giới hạn kích thước body và từng trường ngay ở tầng parse JSON, trước mọi xử lý.</li>
        <li>
          Với dịch vụ nhận regex <b>do người dùng nhập</b> (tìm kiếm, rule cảnh báo): bắt buộc RE2 hoặc timeout, không có ngoại lệ.
        </li>
        <li>
          Regex cũng là một dạng so khớp chuỗi trong cấu trúc dữ liệu: bảng băm có “HashDoS” tương tự khi kẻ tấn công tạo va chạm, xem{' '}
          <a href="#/lesson/hash-table">Hash table</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'regex-redos',
  section: 'runtime',
  order: 409,
  level: 'Middle',
  title: 'Regex & ReDoS',
  short: 'Backtracking làm treo CPU',
  summary:
    'Một regex kiểm tra email làm CPU 100%: engine backtracking hoạt động thế nào, mẫu nào bùng nổ mũ, và cách phòng (RE2, giới hạn độ dài, timeout).',
  code: [{ name: 'signup', lang: 'go', source: '', variants: SIGNUP, caption: 'Endpoint đăng ký: giới hạn độ dài, mẫu không nhập nhằng, engine an toàn' }],
  inputs: [
    { key: 'len', label: 'Độ dài input (số chữ a)', type: 'range', min: 10, max: 30, step: 1 },
    {
      key: 'pattern',
      label: 'Mẫu regex',
      type: 'select',
      options: [
        { value: 'bad', label: 'Mẫu xấu: ([a-z0-9]+\\.?)+@' },
        { value: 'fixed', label: 'Mẫu đã sửa: [a-z0-9]+(\\.[a-z0-9]+)*@' },
      ],
    },
    {
      key: 'engine',
      label: 'Engine',
      type: 'select',
      options: [
        { value: 'backtrack', label: 'Backtracking (V8, Java, .NET, PCRE)' },
        { value: 'linear', label: 'Tuyến tính (RE2, Go, Rust)' },
      ],
    },
  ],
  defaults: { len: 30, pattern: 'bad', engine: 'backtrack' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'danger', label: 'Bùng nổ / thất bại / quá tải' },
    { tone: 'app', label: 'Nhóm đang khớp' },
    { tone: 'ok', label: 'An toàn / sau khi sửa' },
    { tone: 'kernel', label: 'Event loop, hàng đợi' },
  ],
};

export default lesson;
