import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x03). */
export const ITEMS_X03: PracticeItem[] = [
  /* ---------- green-threads ---------- */
  {
    id: 'runtime-deep.gmp-thread-explosion',
    phase: 'runtime-deep',
    lesson: 'green-threads',
    kind: 'debug',
    prompt:
      'Service Go (1.24) xử lý ~800 req/s, mỗi request đọc một file template trên ổ NFS. Sáng nay NFS chậm, pod crash liên tục. Log và schedtrace trước lúc chết như dưới. Nguyên nhân gốc?',
    code: `SCHED 60012ms: gomaxprocs=8 idleprocs=0 threads=4127 spinningthreads=1 runqueue=312
SCHED 61013ms: gomaxprocs=8 idleprocs=0 threads=9876 spinningthreads=0 runqueue=1904
runtime: program exceeds 10000-thread limit
fatal error: thread exhaustion`,
    options: [
      {
        text: 'Có quá nhiều goroutine (hàng chục nghìn) nên runtime hết bộ nhớ stack',
        why: 'Goroutine đang chờ chỉ tốn vài KB và không cần thread riêng. Thông báo lỗi nói rõ là hết giới hạn THREAD, không phải bộ nhớ.',
      },
      {
        text: 'GOMAXPROCS = 8 quá thấp, cần tăng để runtime có thêm thread',
        why: 'GOMAXPROCS là số P chạy code Go cùng lúc; nó không giới hạn số M bị kẹt trong syscall. Tăng nó không giải quyết được việc mỗi lệnh read chặn giữ một thread.',
      },
      {
        text: 'Đọc file thường không đi qua netpoller: mỗi goroutine kẹt trong read(2) giữ một M, sysmon trao P cho M mới, NFS chậm làm số thread kẹt vượt 10 000',
        correct: true,
        why: 'epoll không hỗ trợ file thường, nên read chặn thật. Số thread ≈ tốc độ request × thời gian chặn: 800 req/s × vài giây NFS = hàng nghìn. Sửa: semaphore giới hạn lệnh đọc file, cache template trong RAM, timeout/soft mount.',
      },
      {
        text: 'Goroutine bị leak vì thiếu context timeout cho query DB',
        why: 'Leak goroutine chờ mạng làm tăng bộ nhớ chứ không tăng số thread: goroutine chờ socket park ở netpoller, không giữ M.',
      },
    ],
  },
  {
    id: 'runtime-deep.vt-pinning-jdk21',
    phase: 'runtime-deep',
    lesson: 'green-threads',
    kind: 'predict',
    prompt:
      'Spring Boot 3.3 trên JDK 21, bật spring.threads.virtual.enabled=true, pod 4 CPU. Một bean lấy token như dưới, API token thỉnh thoảng trả lời mất 3 s. Điều gì xảy ra trong 3 s đó?',
    code: `public synchronized String token() {
    if (expired()) {
        cached = http.send(req, BodyHandlers.ofString()).body(); // 3 s
    }
    return cached;
}`,
    options: [
      {
        text: 'Chỉ các request cần token chậm 3 s; request khác như /health vẫn chạy vì virtual thread rất rẻ',
        why: 'Trên JDK 21–23, VT chặn trong synchronized bị ghim vào carrier, và VT chờ vào monitor cũng bị ghim. Chỉ cần 4 VT như vậy là hết cả 4 carrier.',
      },
      {
        text: 'Cả 4 carrier bị ghim (1 VT chờ HTTP, các VT khác chờ monitor), mọi request khác kể cả /health đứng yên tới khi HTTP xong',
        correct: true,
        why: 'ForkJoinPool không bù carrier cho monitorenter. Server CPU ~0% mà không trả lời ai. Sửa: refresh ngoài khoá, ReentrantLock thay synchronized, hoặc lên JDK 24+ (JEP 491).',
      },
      {
        text: 'ForkJoinPool tự tạo thêm carrier (tối đa 256) nên chỉ chậm nhẹ',
        why: 'Cơ chế bù chỉ áp dụng cho thao tác JDK biết trước là chặn (file I/O, Object.wait). Ghim do synchronized không được bù.',
      },
    ],
  },
  {
    id: 'runtime-deep.gmp-facts',
    phase: 'runtime-deep',
    lesson: 'green-threads',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ phát biểu đúng về bộ lập lịch của Go (1.22+) và virtual thread của Java (21–25).',
    options: [
      {
        text: 'Go ngắt một goroutine chạy liền ~10 ms kể cả khi vòng lặp không gọi hàm nào, nhờ tín hiệu SIGURG (từ Go 1.14)',
        correct: true,
        why: 'sysmon phát hiện G chạy quá forcePreemptNS và gửi tín hiệu; handler đưa G về global queue ở điểm an toàn.',
      },
      {
        text: 'Virtual thread của Java cũng bị ngắt theo time slice như goroutine',
        why: 'Bộ lập lịch VT không chia thời gian: VT tính toán dài giữ carrier tới khi xong hoặc tới khi chặn.',
      },
      {
        text: 'Khi một P hết việc, nó trộm một nửa local run queue của P khác',
        correct: true,
        why: 'runqsteal lấy n - n/2 G. ForkJoinPool của Java thì trộm từng task một.',
      },
      {
        text: 'Goroutine chờ socket giữ một thread OS ngủ trong kernel cho tới khi có dữ liệu',
        why: 'Socket non-blocking + epoll: G park ở netpoller, M chạy G khác. Chỉ syscall chặn thật (file, cgo) mới giữ thread.',
      },
      {
        text: 'Từ Go 1.25, trên Linux GOMAXPROCS mặc định theo giới hạn CPU của cgroup thay vì số lõi của node',
        correct: true,
        why: 'Trước đó pod limits.cpu=2 trên node 32 lõi có GOMAXPROCS=32 và bị throttle; bản cũ cần automaxprocs.',
      },
      {
        text: 'Muốn giới hạn số VT gọi DB cùng lúc, nên dùng Executors.newFixedThreadPool(20) với thread factory tạo VT',
        why: 'Không pool VT. Giới hạn đồng thời bằng Semaphore (hoặc chính kích thước connection pool + timeout).',
      },
    ],
  },
  {
    id: 'runtime-deep.gomaxprocs-throttle',
    phase: 'runtime-deep',
    lesson: 'green-threads',
    kind: 'estimate',
    prompt:
      'Service Go 1.23 chạy trong pod limits.cpu: 2 (CFS quota 200 ms mỗi chu kỳ 100 ms) trên node 32 lõi, nên GOMAXPROCS = 32. Đầu chu kỳ có một đợt tải làm cả 32 thread cùng bận CPU. Trong chu kỳ 100 ms đó, tiến trình bị throttle (không được chạy) khoảng bao nhiêu ms?',
    answer: 94,
    unit: 'ms',
    tolerance: 1.5,
    solution:
      '32 thread chạy song song tiêu 32 ms CPU mỗi 1 ms thời gian thực. Quota 200 ms hết sau 200 / 32 ≈ 6,25 ms. Phần còn lại của chu kỳ, 100 − 6,25 ≈ 94 ms, mọi thread bị throttle: request đang dở đứng yên, p99 tăng gần 100 ms dù CPU trung bình thấp. Go 1.25 (hoặc automaxprocs) đặt GOMAXPROCS = 2: quota tiêu đều trong cả chu kỳ.',
  },
  {
    id: 'runtime-deep.netpoll-order',
    phase: 'runtime-deep',
    lesson: 'green-threads',
    kind: 'order',
    prompt: 'Goroutine G1 gọi conn.Read() khi socket chưa có dữ liệu. Sắp xếp các sự kiện theo đúng thứ tự.',
    steps: [
      'read() trên fd non-blocking trả về EAGAIN',
      'Runtime gọi gopark: G1 chuyển sang chờ, gắn vào pollDesc của fd',
      'M quay lại schedule() và chạy G khác trên cùng P',
      'Dữ liệu tới, epoll_wait (netpoll) trả về sự kiện cho fd',
      'G1 được đưa vào run queue (runnable)',
      'Một P nhặt G1, G1 chạy tiếp ngay sau lời gọi Read với dữ liệu đã có',
    ],
    explain:
      'Socket trong Go luôn non-blocking và đã đăng ký epoll lúc tạo. EAGAIN khiến G park chứ không chặn thread; M chạy việc khác. Khi netpoll (từ findRunnable, sysmon hoặc M rảnh chặn trong epoll_wait) thấy fd sẵn sàng, G được đưa lại run queue và chạy tiếp từ đúng chỗ dừng.',
  },
  {
    id: 'runtime-deep.vt-review',
    phase: 'runtime-deep',
    lesson: 'green-threads',
    kind: 'review',
    prompt:
      'Đoạn code bật virtual thread cho service gọi DB (HikariCP mặc định 10 conn) và API ngoài, chạy JDK 21. Đánh dấu các dòng có vấn đề.',
    lines: [
      'ExecutorService exec = Executors.newFixedThreadPool(200, Thread.ofVirtual().factory());',
      'static final ThreadLocal<byte[]> BUF = ThreadLocal.withInitial(() -> new byte[1 << 20]);',
      'final Semaphore dbLimit = new Semaphore(10);',
      '',
      'void handle(Request r) throws Exception {',
      '    dbLimit.acquire();',
      '    try { rows = jdbc.queryForList(SQL, r.id()); }',
      '    finally { dbLimit.release(); }',
      '    synchronized (cache) {',
      '        cache.put(r.id(), partnerApi.fetch(r.id())); // HTTP 200-800 ms',
      '    }',
      '    byte[] buf = BUF.get();',
      '    render(rows, buf);',
      '}',
    ],
    bugs: [
      { line: 1, why: 'Pool virtual thread là sai công cụ: VT rẻ, mỗi tác vụ một VT mới (newVirtualThreadPerTaskExecutor). Giới hạn đồng thời bằng Semaphore như dòng 3.' },
      { line: 2, why: 'ThreadLocal 1 MB cho mỗi thread: với hàng chục nghìn VT là hàng chục GB. Dùng buffer pool chung hoặc cấp phát theo request, ngữ cảnh thì dùng ScopedValue.' },
      { line: 10, why: 'Gọi HTTP bên trong synchronized: trên JDK 21–23 VT bị ghim vào carrier, vài request là hết carrier. Gọi API ngoài khoá, chỉ khoá đoạn put (hoặc dùng ConcurrentHashMap).' },
    ],
    explain:
      'Dùng newVirtualThreadPerTaskExecutor; Semaphore (dòng 3, 6–8) là cách đúng để không vượt pool DB. Bỏ ThreadLocal làm cache object lớn. Đưa partnerApi.fetch ra ngoài synchronized; lên JDK 24+ thì hết ghim do synchronized nhưng khoá vẫn tuần tự hoá các request.',
  },
  {
    id: 'runtime-deep.green-threads-explain',
    phase: 'runtime-deep',
    lesson: 'green-threads',
    kind: 'open',
    prompt: 'So sánh goroutine, Java virtual thread và thread OS: vì sao green thread giữ được hàng trăm nghìn kết nối, và những trường hợp nào nó không giúp?',
    answer:
      'Thread OS đặt trước 1–8 MB stack và đổi ngữ cảnh qua kernel 1–5 µs, nên vài nghìn thread là chạm giới hạn. Goroutine và virtual thread chỉ tốn vài KB, và khi chờ I/O mạng thì runtime park chúng ở poller (epoll) rồi cho thread OS chạy đơn vị khác, nên hàng trăm nghìn kết nối chờ chỉ cần vài thread bằng số lõi. Chúng không giúp khi: syscall chặn thật (đọc file, cgo/JNI) vẫn giữ một thread, Go thì tạo thêm M tới giới hạn 10 000, Java bù carrier tới 256; việc nặng CPU vẫn chỉ có số lõi, và VT/tokio không bị ngắt nên còn chặn request khác; tài nguyên phía sau như pool DB vẫn có giới hạn. Ở Java 21–23 còn bị ghim khi chặn trong synchronized. Vì vậy vẫn cần semaphore, timeout và tách việc CPU.',
    points: [
      'Thread OS đắt: stack MB, context switch qua kernel, giới hạn số lượng',
      'Chờ I/O mạng: park ở poller/epoll, không giữ thread OS',
      'Syscall chặn thật (file, cgo/JNI) vẫn giữ thread: Go thêm M, Java bù carrier',
      'CPU không nhân lên; Go ngắt sau 10 ms, VT/tokio thì không',
      'Vẫn phải giới hạn tài nguyên phía sau (pool DB) bằng semaphore + timeout; Java 21 coi chừng pinning',
    ],
  },

  /* ---------- memory-model ---------- */
  {
    id: 'runtime-deep.mm-hoisted-flag',
    phase: 'runtime-deep',
    lesson: 'memory-model',
    kind: 'predict',
    prompt:
      'Worker Java chờ lệnh dừng như dưới. Gọi stop() từ thread khác sau 5 giây. Chạy bằng JDK 21, server mode, vòng lặp đã chạy đủ lâu để JIT C2 biên dịch. Điều gì có thể xảy ra?',
    code: `class Worker implements Runnable {
    private boolean running = true;
    public void stop() { running = false; }
    public void run() { while (running) { count++; } }
}`,
    options: [
      {
        text: 'Worker dừng trong vòng vài micro giây vì cache coherence đẩy giá trị mới sang lõi kia',
        why: 'Coherence chỉ giúp khi lõi thật sự đọc lại bộ nhớ. JIT được phép giữ running trong thanh ghi vì nó không phải volatile.',
      },
      {
        text: 'Worker có thể không bao giờ dừng: JIT đọc running một lần rồi biến vòng lặp thành vô hạn',
        correct: true,
        why: 'Không có happens-before giữa stop() và run(), nên JIT coi running là bất biến trong vòng lặp và hoist lệnh đọc. Khai báo volatile (hoặc AtomicBoolean) để buộc đọc lại mỗi vòng.',
      },
      {
        text: 'Ném IllegalMonitorStateException vì truy cập field từ hai thread mà không synchronized',
        why: 'Java không kiểm tra data race lúc chạy; exception đó chỉ xảy ra khi gọi wait/notify mà không giữ monitor.',
      },
    ],
  },
  {
    id: 'runtime-deep.mm-dcl-arm',
    phase: 'runtime-deep',
    lesson: 'memory-model',
    kind: 'debug',
    prompt:
      'Sau khi chuyển service C# từ máy x86 sang AWS Graviton (ARM64), thỉnh thoảng vài request đầu tiên sau mỗi lần pod khởi động ném NullReferenceException ở cfg.Url.Host. Code khởi tạo như dưới. Nguyên nhân và cách sửa đúng?',
    code: `static Config? _cfg;
static Config Get() {
    if (_cfg == null) {
        lock (Gate) {
            if (_cfg == null) _cfg = new Config(LoadUrl(), 5432);
        }
    }
    return _cfg;
}`,
    options: [
      {
        text: 'lock trên ARM chậm hơn nên hai thread cùng tạo Config; thêm một lần kiểm tra nữa',
        why: 'Check 2 trong khoá đã chặn việc tạo hai lần. Lỗi là thread không đi qua khoá vẫn thấy object.',
      },
      {
        text: 'LoadUrl() trả null khi chạy song song; bọc nó bằng try/catch và thử lại',
        why: 'Lỗi chỉ xuất hiện ở lần khởi tạo đầu và chỉ trên ARM: dấu hiệu của sắp lại lệnh ghi, không phải của LoadUrl.',
      },
      {
        text: 'Thread khác đọc _cfg ở check 1 không khoá, thấy tham chiếu đã công bố trong khi field Url chưa hiện ra (ARM đảo thứ tự ghi); dùng Lazy<Config> hoặc Volatile.Read/Write cho _cfg',
        correct: true,
        why: 'Không có happens-before giữa lệnh ghi field trong constructor và lệnh đọc field của thread đi đường tắt. Lazy<T> (ExecutionAndPublication) hoặc công bố bằng release / đọc bằng acquire sửa tận gốc.',
      },
    ],
  },
  {
    id: 'runtime-deep.mm-facts',
    phase: 'runtime-deep',
    lesson: 'memory-model',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ phát biểu đúng về memory model.',
    options: [
      {
        text: 'Khai báo volatile long counter trong Java làm cho counter++ an toàn giữa nhiều thread',
        why: 'Volatile cho visibility và thứ tự, không cho atomicity: ++ vẫn là đọc rồi ghi riêng. Cần AtomicLong/LongAdder.',
      },
      {
        text: 'Trên x86-64, phần cứng giữ thứ tự ghi–ghi, nhưng compiler/JIT vẫn được phép đảo hai lệnh ghi không đồng bộ',
        correct: true,
        why: 'TSO chỉ ràng buộc các lệnh đã phát ra; trước đó compiler có quyền sắp lại vì chương trình được giả định không có data race.',
      },
      {
        text: 'Ghi atomic release rồi một thread khác đọc acquire thấy đúng giá trị đó tạo ra quan hệ happens-before giữa hai thread',
        correct: true,
        why: 'Đó là cạnh synchronizes-with; mọi lệnh ghi trước release đều thấy được sau acquire.',
      },
      {
        text: 'Thêm Thread.sleep(100) trước khi đọc cờ đảm bảo đọc được giá trị mới',
        why: 'Sleep không tạo happens-before. Nó chỉ làm lỗi hiếm hơn, và không ngăn compiler hoist lệnh đọc.',
      },
      {
        text: 'unlock(m) ở thread A synchronizes-with lần lock(m) kế tiếp ở thread B',
        correct: true,
        why: 'Vì vậy mọi thứ A ghi trong vùng khoá đều thấy được với B sau khi lấy cùng khoá đó.',
      },
      {
        text: 'go test -race chứng minh chương trình không có data race nếu chạy không báo lỗi',
        why: 'Race detector chỉ bắt race thật sự xảy ra trong lần chạy đó (đường code được thực thi, thứ tự xen kẽ đó). Không báo lỗi không phải là chứng minh.',
      },
    ],
  },
  {
    id: 'runtime-deep.mm-go-review',
    phase: 'runtime-deep',
    lesson: 'memory-model',
    kind: 'review',
    prompt: 'Đoạn Go chạy nhiều goroutine xử lý job và báo tiến độ. Đánh dấu các dòng có data race hoặc lỗi đồng bộ.',
    lines: [
      'var processed int64',
      'var done bool',
      'var cfg = sync.OnceValue(loadConfig)',
      '',
      'func worker(jobs <-chan Job, wg *sync.WaitGroup) {',
      '    defer wg.Done()',
      '    for j := range jobs {',
      '        handle(j, cfg())',
      '        processed++',
      '    }',
      '}',
      '',
      'func monitor() {',
      '    for !done {',
      '        log.Printf("processed=%d", atomic.LoadInt64(&processed))',
      '        time.Sleep(time.Second)',
      '    }',
      '}',
    ],
    bugs: [
      { line: 9, why: 'Nhiều goroutine cùng processed++ không atomic: mất cập nhật, và là data race với lệnh atomic.LoadInt64 ở dòng 15 (trộn truy cập atomic và thường). Dùng atomic.Int64 và .Add(1).' },
      { line: 14, why: 'Đọc biến bool done (được goroutine khác ghi) không đồng bộ: data race, compiler được phép hoist khiến monitor không bao giờ dừng. Dùng atomic.Bool hoặc context/channel đóng.' },
    ],
    explain:
      'sync.OnceValue (dòng 3) và WaitGroup là đúng. Đổi processed sang atomic.Int64 và dùng .Add/.Load ở mọi nơi; thay done bằng ctx.Done() hoặc atomic.Bool. Chạy go test -race sẽ báo cả hai chỗ khi có test chạy song song.',
  },
  {
    id: 'runtime-deep.mm-hb-chain',
    phase: 'runtime-deep',
    lesson: 'memory-model',
    kind: 'order',
    prompt:
      'Thread A: data = 42; ready.store(true, Release). Thread B: while !ready.load(Acquire) {}; print(data). Sắp xếp các mắt xích của chuỗi happens-before chứng minh B in 42.',
    steps: [
      'A ghi data = 42',
      'A ghi ready = true với ngữ nghĩa release (ghi phía trên không được dời xuống sau)',
      'B đọc ready bằng acquire và thấy đúng giá trị true do A ghi (synchronizes-with)',
      'Lệnh đọc data của B nằm sau lệnh acquire theo thứ tự chương trình (không được dời lên trước)',
      'Bắc cầu: ghi data xảy ra trước đọc data, nên B phải thấy 42',
    ],
    explain:
      'Happens-before = thứ tự chương trình trong mỗi thread + cạnh synchronizes-with giữa thread, lấy bắc cầu. Release giữ ghi phía trước, acquire giữ đọc phía sau; cặp release/acquire trên cùng biến nối hai thread lại.',
  },
  {
    id: 'runtime-deep.mm-contended-atomic',
    phase: 'runtime-deep',
    lesson: 'memory-model',
    kind: 'estimate',
    prompt:
      'Bộ đếm request dùng chung là một AtomicLong. 16 thread trên 16 lõi cùng incrementAndGet() liên tục, tổng 20 triệu lần. Khi tranh chấp, mỗi thao tác phải kéo cache line từ lõi khác về, cỡ 50 ns, và các thao tác trên cùng một line gần như tuần tự. Tổng thời gian chỉ để tăng bộ đếm khoảng bao nhiêu ms?',
    answer: 1000,
    unit: 'ms',
    tolerance: 2,
    solution:
      'Các RMW trên cùng một cache line bị xếp hàng: 20 000 000 × 50 ns = 1 000 000 000 ns = 1 000 ms, dù có 16 lõi. Nếu mỗi thread tăng ô riêng (LongAdder, ô đệm 64 byte) thì mỗi lần chỉ ~1–2 ns trên cache của chính lõi đó: cả việc chạy song song chỉ mất vài ms.',
  },
  {
    id: 'runtime-deep.memory-model-explain',
    phase: 'runtime-deep',
    lesson: 'memory-model',
    kind: 'open',
    prompt: 'Giải thích vì sao một thread có thể đọc thấy giá trị cũ dù thread kia đã ghi xong, happens-before là gì, và vì sao code chạy ổn trên x86 có thể hỏng trên ARM.',
    answer:
      'Để nhanh, compiler/JIT được sắp lại lệnh, giữ biến trong thanh ghi, hoist lệnh đọc ra khỏi vòng lặp, miễn là một thread đơn lẻ không nhận ra; CPU thì để lệnh ghi chờ trong store buffer và có thể cho chúng hiện ra với lõi khác theo thứ tự khác. Ngôn ngữ chỉ hứa thấy giá trị đúng khi có happens-before: thứ tự chương trình trong một thread cộng các cạnh synchronizes-with giữa thread (ghi release/volatile → đọc acquire thấy giá trị đó, unlock → lock, gửi → nhận channel, start/join), lấy bắc cầu. Hai truy cập cùng biến có ít nhất một ghi mà không có happens-before là data race. x86 dùng TSO: chỉ cho đọc vượt ghi, nên nhiều code thiếu đồng bộ tình cờ đúng ở tầng phần cứng; ARM64 cho đảo gần như mọi cặp, nên lỗi như cờ báo hiệu hay DCL không volatile hiện ra. Sửa bằng atomic/volatile, mutex, hoặc tốt nhất là không chia sẻ (channel, Once, Lazy), và kiểm bằng go test -race, TSan, jcstress.',
    points: [
      'Compiler/JIT sắp lại và hoist; CPU có store buffer và đảo thứ tự',
      'Happens-before = thứ tự chương trình + synchronizes-with, bắc cầu',
      'Nguồn synchronizes-with: release/acquire (atomic, volatile), unlock→lock, channel, start/join',
      'x86 TSO che bớt lỗi, ARM64 thì không; compiler không che ở đâu cả',
      'Công cụ: go test -race, ThreadSanitizer, jcstress; ưu tiên không chia sẻ',
    ],
  },
];
