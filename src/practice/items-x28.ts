import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x28). */
export const ITEMS_X28: PracticeItem[] = [
  /* ================= error-handling ================= */
  {
    id: 'craft.err-wrap-percent-v',
    phase: 'craft',
    lesson: 'error-handling',
    kind: 'predict',
    prompt:
      'Repo trả fmt.Errorf("get product %d: %w", id, ErrNotFound). Một đồng nghiệp sửa service thành dòng dưới đây. Middleware ở rìa map lỗi bằng errors.Is(err, ErrNotFound) → 404, còn lại → 500. Gọi với sản phẩm không tồn tại, client nhận gì?',
    code: `p, err := s.repo.GetProduct(ctx, id)
if err != nil {
    return nil, fmt.Errorf("place order: %v", err)
}`,
    options: [
      {
        text: '404, vì message vẫn chứa chữ "not found"',
        why: 'errors.Is không đọc message. Nó đi theo chuỗi Unwrap(); %v chỉ chép chuỗi, không giữ lỗi bên trong.',
      },
      {
        text: '500, vì %v biến lỗi thành chuỗi nên errors.Is không còn thấy ErrNotFound',
        correct: true,
        why: 'Chỉ %w tạo lỗi có Unwrap() trỏ về lỗi gốc. Với %v, chuỗi lỗi bị cắt ở service; rìa rơi vào nhánh mặc định 500. Sửa: dùng %w.',
      },
      {
        text: 'Lỗi biên dịch, vì %v không dùng được với error',
        why: '%v in được mọi giá trị, kể cả error; code biên dịch bình thường. Đó chính là lý do lỗi này hay lọt qua review.',
      },
      {
        text: '404, vì errors.Is so sánh theo kiểu (type) của lỗi',
        why: 'errors.Is so sánh giá trị sentinel dọc chuỗi Unwrap; errors.As mới tìm theo kiểu. Cả hai đều cần chuỗi bọc còn nguyên.',
      },
    ],
  },
  {
    id: 'craft.err-status-mapping',
    phase: 'craft',
    lesson: 'error-handling',
    kind: 'multi',
    prompt: 'API POST /orders. Chọn TẤT CẢ cách map lỗi → HTTP status hợp lý.',
    options: [
      {
        text: 'qty = 0 trong body → 400 (hoặc 422), không ghi log ERROR',
        correct: true,
        why: 'Lỗi của người gọi: gửi lại y nguyên vẫn sai, không nên đánh thức on-call.',
      },
      {
        text: 'Trùng Idempotency-Key (Postgres 23505) → 409 Conflict',
        correct: true,
        why: 'Xung đột với trạng thái hiện có. Client đọc lại đơn đã tạo thay vì tạo mới.',
      },
      {
        text: 'Payment API timeout sau 2s → 400, vì request của client không thành công',
        why: 'Lỗi không nằm ở client. 503 (tạm thời, kèm Retry-After) hoặc 504 cho client biết có thể thử lại với cùng idempotency key.',
      },
      {
        text: 'NullPointerException trong service → 500, body chỉ có mã tra cứu',
        correct: true,
        why: 'Bug của mình. Không có status nghiệp vụ nào đúng; stack trace chỉ vào log.',
      },
      {
        text: 'Sản phẩm không tồn tại → 500, vì DB trả về lỗi sql.ErrNoRows',
        why: 'Repo nên dịch "0 dòng" thành NotFound → 404. Để lọt thành 500 làm dashboard báo lỗi hệ thống cho một tình huống bình thường.',
      },
      {
        text: 'Mọi lỗi → 200 với body {"success": false} để client dễ xử lý',
        why: 'Gateway, retry, cache, metric đều dựa vào status. 200 cho lỗi làm cache lưu lỗi và dashboard báo 0% lỗi.',
      },
    ],
  },
  {
    id: 'craft.err-review-service',
    phase: 'craft',
    lesson: 'error-handling',
    kind: 'review',
    prompt: 'Review đoạn Node (Express) cho POST /orders. Đánh dấu các dòng có lỗi xử lý lỗi.',
    lines: [
      'async function getProduct(id) {',
      '  const { rows } = await pool.query("SELECT * FROM products WHERE id = $1", [id]);',
      '  if (rows.length === 0) throw new AppError("not_found", `get product ${id}`);',
      '  return rows[0];',
      '}',
      'async function insertOrder(key, p, qty) {',
      '  try {',
      '    return await pool.query("INSERT INTO orders(idem_key, product_id, qty) VALUES ($1,$2,$3) RETURNING id", [key, p.id, qty]);',
      '  } catch (e) {}',
      '}',
      'async function placeOrder(input) {',
      '  try {',
      '    const p = await getProduct(input.productId);',
      '    return await insertOrder(input.idemKey, p, input.qty);',
      '  } catch (e) {',
      '    logger.error(e, "place order failed");',
      '    throw new Error("place order failed: " + e.message);',
      '  }',
      '}',
      'app.use((err, req, res, next) => {',
      '  if (err.message.includes("not found")) return res.status(404).json({ code: "NOT_FOUND" });',
      '  res.status(500).send(err.stack);',
      '});',
    ],
    bugs: [
      {
        line: 9,
        why: 'catch rỗng nuốt mọi lỗi INSERT, kể cả 23505 trùng idempotency key: hàm trả undefined, handler vẫn báo 201. Phải dịch 23505 thành AppError("conflict", …, { cause: e }) và ném lại các lỗi khác.',
      },
      {
        line: 17,
        why: 'Ném Error mới không kèm cause: mất loại lỗi (AppError.kind) và lỗi gốc. Kết hợp với dòng log phía trên, mỗi lỗi bị log hai lần (ở đây và ở rìa). Không cần try/catch ở service.',
      },
      {
        line: 21,
        why: 'Phân loại bằng chuỗi message: gãy khi ai đó đổi câu chữ. Dùng err instanceof AppError và err.kind.',
      },
      {
        line: 22,
        why: 'Trả stack trace cho client: lộ đường dẫn file, thư viện, câu SQL. Body 5xx chỉ nên có code chung và request id; stack để trong log.',
      },
    ],
    explain:
      'Repo: dịch lỗi driver sang AppError có kind + cause (dòng 3 đã đúng). Service: không try/catch, để lỗi bay lên. Rìa: map theo kind, log đúng một lần kèm req_id, body chỉ có code/message công khai/request_id.',
  },
  {
    id: 'craft.err-flow-order',
    phase: 'craft',
    lesson: 'error-handling',
    kind: 'order',
    prompt:
      'POST /orders với sản phẩm 42 đã bị xoá, code xử lý lỗi theo kiểu "bọc + map ở rìa". Xếp các sự kiện theo đúng thứ tự xảy ra.',
    steps: [
      'Postgres trả 0 dòng cho SELECT sản phẩm 42',
      'Repo dịch "0 dòng" thành lỗi NotFound kèm ngữ cảnh "get product 42"',
      'Service bọc thêm "place order" và trả lỗi lên, giữ lỗi bên trong',
      'Handler trả lỗi lên nguyên vẹn, không log',
      'Middleware ở rìa nhận ra nhóm NotFound và chọn 404',
      'Middleware ghi một dòng log có req_id và cả chuỗi lỗi',
      'Client nhận 404 với code NOT_FOUND và request_id',
    ],
    explain:
      'Lỗi sinh ở dưới cùng và đi ngược lên từng tầng gọi. Mỗi tầng chỉ thêm thứ nó biết (repo: id sản phẩm, service: thao tác nghiệp vụ). Chỉ rìa biết HTTP nên phân loại và log ở đó, rồi mới ghi response.',
  },
  {
    id: 'craft.err-silent-double-charge',
    phase: 'craft',
    lesson: 'error-handling',
    kind: 'debug',
    prompt:
      'Sau một đợt mạng di động chập chờn, tổng đài nhận nhiều khiếu nại "bị trừ tiền hai lần". Dashboard cả tuần: tỉ lệ 5xx 0,02%, không alert nào. Log không có dòng lỗi nào cho các đơn bị khiếu nại; trong DB các request lặp đều trả 201 với {"id": 0}. Nguyên nhân khả dĩ nhất?',
    options: [
      {
        text: 'Payment API bị lỗi trừ tiền lặp, phải liên hệ đối tác',
        why: 'Payment nhận hai lệnh trừ tiền thật từ mình (một cho đơn thật, một cho "đơn 0"). Vấn đề là mình gửi lệnh thứ hai.',
      },
      {
        text: 'Repo nuốt lỗi trùng Idempotency-Key (23505) và trả đơn rỗng, nên service vẫn gọi thanh toán lần nữa',
        correct: true,
        why: 'id = 0, không log, status 201: dấu hiệu kinh điển của catch rỗng. Unique constraint đã chặn đúng, nhưng lỗi bị nuốt nên nghiệp vụ chạy tiếp. Sửa: dịch 23505 thành Conflict → 409 và không gọi Payment.',
      },
      {
        text: 'Log bị mất vì hệ thống log quá tải',
        why: 'Nếu log mất ngẫu nhiên thì vẫn thấy lỗi ở các đơn khác; và 201 với id = 0 không giải thích được bằng mất log.',
      },
      {
        text: 'Thiếu unique constraint trên idem_key',
        why: 'Thiếu constraint thì sẽ có hai đơn thật với id khác nhau, không phải đơn id = 0.',
      },
    ],
  },
  {
    id: 'craft.err-panic-for-business',
    phase: 'craft',
    lesson: 'error-handling',
    kind: 'tradeoff',
    prompt:
      'Trong service Go, đồng nghiệp đề xuất: "Khi không tìm thấy sản phẩm thì panic(ErrNotFound), middleware recover() rồi map ra 404, đỡ phải viết if err != nil ở mọi tầng." Bạn chọn cách nào?',
    options: [
      {
        text: 'Đồng ý: recover ở rìa bắt được, code ngắn hơn',
        why: 'Panic cho luồng nghiệp vụ bình thường làm mọi goroutine con (không có recover) có thể sập cả process, defer chạy tốn kém, và người đọc không thấy hàm nào có thể "lỗi".',
      },
      {
        text: 'Trả error có loại (ErrNotFound bọc %w), để panic cho bug và trạng thái không thể tiếp tục',
        correct: true,
        why: 'Not found là kết quả bình thường, phải hiện trong chữ ký hàm. Panic chỉ cho bug (nil pointer, invariant hỏng); recover ở rìa là lưới an toàn 500, không phải cơ chế điều khiển.',
      },
      {
        text: 'Trả nil, nil khi không tìm thấy để tầng trên tự kiểm tra',
        why: 'Gọi hàm quên kiểm tra nil là nil pointer ở chỗ khác, xa nguyên nhân. Không có loại lỗi để rìa map thành 404.',
      },
      {
        text: 'Ghi thẳng 404 vào ResponseWriter từ trong repository',
        why: 'Repo không biết HTTP; cùng hàm còn được gọi từ job, consumer, gRPC. Và handler phía trên có thể ghi response lần hai.',
      },
    ],
  },
  {
    id: 'craft.err-design-open',
    phase: 'craft',
    lesson: 'error-handling',
    kind: 'open',
    prompt:
      'Phỏng vấn: "Bạn tổ chức xử lý lỗi cho một REST API nhiều tầng (controller–service–repository) thế nào để client nhận đúng status và người trực tìm được nguyên nhân?"',
    answer:
      'Tôi định nghĩa vài nhóm lỗi nghiệp vụ (validation, not found, conflict, upstream) dưới dạng kiểu dữ liệu: sentinel/enum/exception có kind. Repo dịch lỗi driver sang các nhóm đó (0 dòng → NotFound, SQLSTATE 23505 → Conflict) và giữ lỗi gốc làm cause. Các tầng giữa chỉ bọc thêm ngữ cảnh nghiệp vụ hoặc để lỗi bay lên, không log. Một middleware ở rìa map nhóm lỗi sang status (400/404/409/503, còn lại 500), log đúng một lần với request id và cả chuỗi lỗi, trả body có code ổn định, message an toàn và request id, không có stack trace. Bug để bay lên lưới an toàn 500 và alert theo tỉ lệ 5xx.',
    points: [
      'Lỗi có loại (kiểu dữ liệu), không phân loại bằng chuỗi message',
      'Repo dịch lỗi kỹ thuật sang lỗi domain, bọc giữ lỗi gốc (%w / cause)',
      'Một chỗ ở rìa map sang HTTP status, 4xx khác 5xx',
      'Log một lần có request id; không log-và-ném ở mọi tầng',
      'Body không lộ chi tiết nội bộ; không nuốt lỗi',
    ],
  },

  /* ================= cancellation-deadline ================= */
  {
    id: 'runtime-deep.cancel-background-ctx',
    phase: 'runtime-deep',
    lesson: 'cancellation-deadline',
    kind: 'predict',
    prompt:
      'Handler Go dưới đây chạy một báo cáo mất 12 giây. Người dùng đóng tab sau 1 giây; nginx ghi 499 và đóng kết nối tới service. Điều gì xảy ra với query trên Postgres?',
    code: `func (h *Handler) Report(w http.ResponseWriter, r *http.Request) {
    rows, err := h.db.QueryContext(context.Background(), reportSQL, month)
    ...
}`,
    options: [
      {
        text: 'Query dừng ngay, vì net/http huỷ r.Context() khi client đóng kết nối',
        why: 'r.Context() đúng là bị huỷ, nhưng query nhận context.Background(), không phải r.Context(). Chuỗi huỷ đứt ở chính dòng này.',
      },
      {
        text: 'Query dừng khi service cố ghi response và gặp broken pipe',
        why: 'Ghi response chỉ xảy ra sau khi query xong. Lúc đó 12 giây đã trôi qua.',
      },
      {
        text: 'Query chạy đủ 12 giây và giữ một connection của pool suốt thời gian đó',
        correct: true,
        why: 'Không ai gửi cancel tới Postgres. Goroutine, connection và CPU của DB đều làm việc cho người đã đi. Sửa: QueryContext(r.Context(), …) và đặt deadline.',
      },
    ],
  },
  {
    id: 'runtime-deep.cancel-propagates',
    phase: 'runtime-deep',
    lesson: 'cancellation-deadline',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ cách thật sự làm query / lời gọi phía sau dừng khi client bỏ đi hoặc hết deadline.',
    options: [
      {
        text: 'C#: truyền HttpContext.RequestAborted (hoặc linked token có CancelAfter) vào ExecuteReaderAsync và HttpClient.GetAsync',
        correct: true,
        why: 'Npgsql gửi CancelRequest khi token huỷ; HttpClient đóng kết nối.',
      },
      {
        text: 'Node: fetch(url, { signal: AbortSignal.any([ac.signal, AbortSignal.timeout(ms)]) }) với ac.abort() khi res phát "close" trước khi xong',
        correct: true,
        why: 'fetch nghe signal; AbortSignal.any gộp huỷ của client và deadline.',
      },
      {
        text: 'Java: CompletableFuture.cancel(true) trên future đang chạy JDBC query',
        why: 'CompletableFuture.cancel không ngắt thread đang chạy; query vẫn chạy. Cần Statement.setQueryTimeout hoặc cancel ở driver.',
      },
      {
        text: 'Postgres: SET LOCAL statement_timeout theo budget còn lại trong transaction',
        correct: true,
        why: 'Lưới an toàn phía DB: Postgres tự huỷ (57014) dù driver có hỗ trợ huỷ hay không.',
      },
      {
        text: 'Go: ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second) nhưng gọi db.Query(sql) không có ctx',
        why: 'Tạo context mà không truyền vào lời gọi I/O thì không có tác dụng gì. db.Query dùng context.Background() bên trong.',
      },
      {
        text: 'Đặt proxy_read_timeout của nginx xuống 2s',
        why: 'nginx chỉ thôi chờ và trả 504; nó đóng kết nối tới service nhưng service không nghe tín hiệu đó thì vẫn chạy tiếp.',
      },
    ],
  },
  {
    id: 'runtime-deep.cancel-review-go',
    phase: 'runtime-deep',
    lesson: 'cancellation-deadline',
    kind: 'review',
    prompt:
      'Review handler Go gọi song song DB và Pricing API. Yêu cầu: dừng mọi việc khi client đi hoặc hết deadline, dọn dẹp transaction. Đánh dấu các dòng có lỗi.',
    lines: [
      'func (h *Handler) Report(w http.ResponseWriter, r *http.Request) {',
      '    ctx, cancel := context.WithTimeout(r.Context(), 2900*time.Millisecond)',
      '    defer cancel()',
      '    g, gctx := errgroup.WithContext(ctx)',
      '    var rows []Row',
      '    var prices Prices',
      '    g.Go(func() error {',
      '        tx, err := h.db.BeginTx(gctx, &sql.TxOptions{ReadOnly: true})',
      '        if err != nil { return err }',
      '        rows, err = queryReport(gctx, tx)',
      '        return err',
      '    })',
      '    g.Go(func() (err error) {',
      '        req, _ := http.NewRequestWithContext(context.Background(), "GET", pricingURL, nil)',
      '        prices, err = fetchPrices(h.http, req)',
      '        return err',
      '    })',
      '    go h.audit.Record(ctx, r.URL.Path)',
      '    if err := g.Wait(); err != nil { writeErr(w, err); return }',
      '    writeJSON(w, 200, merge(rows, prices))',
      '}',
    ],
    bugs: [
      {
        line: 9,
        why: 'Không có defer tx.Rollback() sau khi mở transaction: bị huỷ giữa chừng thì transaction treo, connection không về pool (idle in transaction).',
      },
      {
        line: 14,
        why: 'Request tới Pricing dùng context.Background(): khi client đi hoặc nhánh DB lỗi, errgroup huỷ gctx nhưng lời gọi này vẫn chạy tới hết. Phải dùng gctx.',
      },
      {
        line: 18,
        why: 'Ghi audit bằng ctx của request trong goroutine riêng: handler trả về là cancel() chạy, audit bị huỷ giữa chừng. Việc phải xong dùng context.WithoutCancel(ctx) (hoặc hàng đợi).',
      },
    ],
    explain:
      'Mọi lời gọi I/O nhận gctx; mở transaction xong là defer tx.Rollback() (gọi sau Commit là no-op); việc nền bắt buộc phải xong thì tách khỏi huỷ của request bằng context.WithoutCancel. Nên phân biệt context.Canceled (không cần trả lời, không log ERROR) với DeadlineExceeded (trả 504) trong writeErr.',
  },
  {
    id: 'runtime-deep.cancel-orphan-pool',
    phase: 'runtime-deep',
    lesson: 'cancellation-deadline',
    kind: 'estimate',
    prompt:
      'Sáng đầu tháng, trang báo cáo nhận 2 request/giây. Query mất 12 giây, client timeout 3 giây rồi người dùng bấm lại; service không truyền huỷ nên mọi query đều chạy đủ 12 giây. Trung bình có bao nhiêu connection DB bị giữ cùng lúc chỉ cho trang này?',
    answer: 24,
    unit: 'connection',
    solution:
      'Định luật Little: số đang bận = tốc độ đến × thời gian giữ = 2/giây × 12 giây = 24 connection. Pool 20 là cạn, các API khác phải chờ connection. Nếu truyền huỷ, mỗi query chỉ giữ tới lúc client đi (~3 giây): 2 × 3 = 6 connection; kèm deadline thì dừng trước 3 giây và trả 504 rõ ràng.',
  },
  {
    id: 'runtime-deep.cancel-chain-order',
    phase: 'runtime-deep',
    lesson: 'cancellation-deadline',
    kind: 'order',
    prompt:
      'Service truyền context đúng cách (Go, pgx, errgroup). Người dùng đóng tab khi query còn đang chạy. Xếp các sự kiện theo thứ tự.',
    steps: [
      'Trình duyệt đóng kết nối TCP tới nginx',
      'nginx ghi 499 và đóng kết nối upstream tới service',
      'net/http huỷ r.Context() của request',
      'errgroup huỷ context chung, lời gọi Pricing bị abort',
      'pgx gửi CancelRequest, Postgres dừng query với lỗi 57014',
      'defer tx.Rollback() chạy và connection trở về pool',
    ],
    explain:
      'Tín hiệu huỷ đi từ ngoài vào trong theo đúng đường request đã đi: client → gateway → server HTTP → context → task con và driver. Dọn dẹp chạy cuối cùng, khi hàm đang chờ query nhận lỗi và thoát.',
  },
  {
    id: 'runtime-deep.cancel-canceled-alerts',
    phase: 'runtime-deep',
    lesson: 'cancellation-deadline',
    kind: 'debug',
    prompt:
      'Sau khi team truyền r.Context() xuống mọi query, kênh alert "error rate" kêu liên tục giờ cao điểm. Log ERROR toàn dòng "context canceled" ở endpoint tìm kiếm có autocomplete (mỗi phím gõ huỷ request trước). p99 và tỉ lệ 5xx ở nginx không đổi. Nên làm gì?',
    options: [
      {
        text: 'Bỏ truyền context để hết lỗi',
        why: 'Quay lại việc chạy query cho người không còn chờ: tải DB tăng đúng giờ cao điểm.',
      },
      {
        text: 'Tách context.Canceled (client tự đi: log INFO/DEBUG, không tính vào error rate) khỏi DeadlineExceeded và lỗi thật',
        correct: true,
        why: 'Huỷ do client là hành vi bình thường, nhất là với autocomplete. Chỉ DeadlineExceeded (mình chậm) và lỗi khác mới là tín hiệu sự cố; nginx ghi những request đó là 499, không phải 5xx.',
      },
      {
        text: 'Tăng timeout của query lên 30 giây',
        why: 'Lỗi là Canceled do client, không phải timeout. Tăng timeout không đổi gì, và làm tầng trong dài hơn tầng ngoài.',
      },
      {
        text: 'Retry query khi gặp context canceled',
        why: 'Context đã huỷ thì mọi lần retry cũng thất bại ngay; và không còn ai chờ kết quả.',
      },
    ],
  },
  {
    id: 'runtime-deep.cancel-timeout-ladder',
    phase: 'runtime-deep',
    lesson: 'cancellation-deadline',
    kind: 'tradeoff',
    prompt:
      'Cấu hình hiện tại: app mobile timeout 10s, API gateway 30s, order-service gọi inventory-service với timeout 15s và retry 3 lần, inventory query DB không timeout. Khi inventory chậm, app báo lỗi sau 10s nhưng DB vẫn đầy query. Chọn hướng sửa tốt nhất.',
    options: [
      {
        text: 'Tăng timeout của app mobile lên 60s cho khớp với tổng thời gian phía sau',
        why: 'Người dùng không chờ 60 giây; họ đóng app hoặc bấm lại, việc mồ côi vẫn nhân lên.',
      },
      {
        text: 'Truyền deadline từ app xuống từng hop (grpc-timeout / header), mỗi hop dùng phần còn lại, retry chỉ trong budget đó, DB có statement_timeout làm lưới an toàn',
        correct: true,
        why: 'Mọi tầng dùng chung một mốc: hết 10s là cả chuỗi dừng. Retry không reset đồng hồ; statement_timeout chặn query vô hạn khi driver không huỷ được.',
      },
      {
        text: 'Giảm timeout gateway xuống 10s, giữ nguyên phần còn lại',
        why: 'Gateway thôi chờ sớm hơn, nhưng order-service vẫn retry 3 × 15s và DB vẫn chạy không giới hạn.',
      },
      {
        text: 'Bỏ retry ở order-service',
        why: 'Giảm được việc nhân ba, nhưng lời gọi 15s và query không timeout vẫn chạy sau khi app đã bỏ đi.',
      },
    ],
  },
];
