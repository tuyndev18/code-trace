import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x22). */
export const ITEMS_X22: PracticeItem[] = [
  /* ---------- search-sync ---------- */
  {
    id: 'middle-ops.search-sync-stale-forever',
    phase: 'middle-ops',
    lesson: 'search-sync',
    kind: 'debug',
    prompt:
      'Mỗi tuần CSKH nhận vài chục ticket "trang tìm kiếm hiện giá khác giỏ hàng". Lệch không tự hết, chỉ hết khi admin sửa lại sản phẩm đó. Handler cập nhật giá như dưới, log có các dòng ở cuối. Nguyên nhân gốc là gì?',
    code: `func UpdatePrice(ctx, id, price) error {
    db.Exec(ctx, "UPDATE products SET price=$1 WHERE id=$2", price, id)
    return es.Index("products", id, Doc{Price: price})
}

WARN es index products/_doc/88213: context deadline exceeded (3s)
WARN es index products/_doc/10422: 429 es_rejected_execution_exception`,
    options: [
      {
        text: 'refresh_interval của ES quá dài nên giá mới chưa hiện',
        why: 'refresh_interval chỉ gây trễ khoảng 1 giây rồi tự hết. Lệch ở đây kéo dài tới lần sửa sau, nghĩa là bản ghi ES không bao giờ được ghi.',
      },
      {
        text: 'Dual write: UPDATE đã commit, lời gọi ES timeout/429 thì không còn ai ghi lại; DB và ES không có transaction chung',
        correct: true,
        why: 'Thay đổi đã bền trong DB nhưng "việc phải cập nhật ES" chỉ tồn tại trong RAM của request. Cần ghi việc đó bền cùng dữ liệu (outbox) hoặc đọc từ WAL (CDC), rồi indexer retry tới khi xong.',
      },
      {
        text: 'Cần bọc cả hai lời gọi trong một transaction DB để rollback khi ES lỗi',
        why: 'Ngộ nhận phổ biến: ES không tham gia transaction của PostgreSQL. ES có thể đã ghi xong dù client nhận timeout, và rollback DB lúc đó tạo ra dữ liệu ma trong ES.',
      },
      {
        text: 'Cache ở CDN giữ trang tìm kiếm cũ',
        why: 'CDN cache hết hạn theo TTL, không giữ lệch tới tận lần sửa sau. Log cho thấy chính lời gọi ghi ES thất bại.',
      },
    ],
  },
  {
    id: 'middle-ops.search-sync-rebalance-replay',
    phase: 'middle-ops',
    lesson: 'search-sync',
    kind: 'predict',
    prompt:
      'Indexer đọc Kafka (key = product_id), ghi ES với version_type=external, version = cột version trong DB, commit offset theo lô mỗi 5 giây. Sản phẩm 1042 đã được ghi v9 vào ES thì indexer bị deploy trước khi commit; consumer mới đọc lại từ offset của sự kiện v8. Chuyện gì xảy ra với doc 1042?',
    options: [
      {
        text: 'ES bị ghi đè về v8 vì sự kiện được giao lại theo đúng thứ tự trong partition',
        why: 'Đúng là sự kiện được giao lại, nhưng với external version ES chỉ nhận version lớn hơn version đang có. 8 < 9 nên bị từ chối.',
      },
      {
        text: 'Kafka bỏ qua sự kiện v8 vì đã được xử lý',
        why: 'Kafka không biết consumer đã xử lý gì ngoài offset đã commit. Offset chưa commit thì sự kiện chắc chắn được giao lại.',
      },
      {
        text: 'ES trả 409 version_conflict cho v8, indexer coi đó là "đã có bản mới hơn", bỏ qua và commit; doc vẫn là v9',
        correct: true,
        why: 'Giao lại là bình thường với at-least-once. External version biến lần ghi trùng/cũ thành no-op, nên indexer idempotent. Nếu indexer còn đọc lại DB thì nó ghi v9 và cũng nhận 409.',
      },
      {
        text: 'Indexer bị kẹt vì 409 được coi là lỗi và retry mãi',
        why: 'Chỉ xảy ra nếu code xử lý 409 như lỗi tạm thời. Indexer viết đúng phải coi 409 là thành công; nếu không, partition bị chặn vĩnh viễn.',
      },
    ],
  },
  {
    id: 'middle-ops.search-sync-ordering-guards',
    phase: 'middle-ops',
    lesson: 'search-sync',
    kind: 'multi',
    prompt:
      'Đồng bộ products từ PostgreSQL sang Elasticsearch qua Kafka. Những biện pháp nào thật sự giúp giá cũ KHÔNG đè được giá mới trong ES?',
    options: [
      {
        text: 'Dùng product_id làm key khi gửi Kafka để mọi thay đổi của một sản phẩm vào cùng partition',
        correct: true,
        why: 'Một partition được một consumer đọc tuần tự, nên các thay đổi của cùng sản phẩm được xử lý theo thứ tự.',
      },
      {
        text: 'Ghi ES với version_type=external, version = cột version (hoặc LSN) của dòng',
        correct: true,
        why: 'Lớp bảo vệ cuối: kể cả khi sự kiện bị giao lại muộn hay backfill chạy đua, ES từ chối version không lớn hơn.',
      },
      {
        text: 'Indexer đọc lại dòng mới nhất từ DB thay vì dùng payload của sự kiện',
        correct: true,
        why: 'Sự kiện cũ giao lại vẫn dẫn tới việc ghi bản mới nhất. Kết hợp với version thì ghi lặp chỉ là 409 vô hại.',
      },
      {
        text: 'Tăng số partition để indexer xử lý nhanh hơn',
        why: 'Tăng thông lượng, không giúp thứ tự. Đổi số partition còn làm key cũ ánh xạ sang partition khác, có thể tạm thời phá thứ tự.',
      },
      {
        text: 'Dùng if_seq_no / if_primary_term của ES cho mọi lần ghi',
        why: 'Đó là optimistic concurrency theo thứ tự ghi vào ES, không phản ánh thứ tự trong DB. Đồng bộ từ nguồn ngoài thì dùng external version.',
      },
    ],
  },
  {
    id: 'middle-ops.search-sync-reindex-order',
    phase: 'middle-ops',
    lesson: 'search-sync',
    kind: 'order',
    prompt: 'Cần đổi analyzer tiếng Việt cho field name trên index 2 triệu sản phẩm mà search không gián đoạn. Xếp các bước theo đúng thứ tự.',
    steps: [
      'Tạo products_v2 với mapping/analyzer mới, replicas 0, refresh_interval -1',
      'Cho indexer ghi mọi sự kiện mới vào cả v1 và v2 (hoặc ghi lại offset để phát lại)',
      'Backfill toàn bộ từ DB theo keyset, mỗi doc kèm version của dòng',
      'Bật lại replicas và refresh, so _count với SELECT count(*) và chạy thử truy vấn',
      'POST _aliases: remove v1 + add v2 trong một request',
      'Giữ v1 vài ngày để có thể chuyển alias ngược, rồi mới xoá',
    ],
    explain:
      'Phải bắt luồng sự kiện mới trước (hoặc cùng lúc) khi backfill bắt đầu, nếu không mọi thay đổi trong lúc backfill sẽ thiếu ở v2; version làm trọng tài khi backfill và sự kiện mới chạy đua. Chỉ chuyển alias khi v2 đã đủ và đã có replica; chuyển trong một request để không có khoảnh khắc alias rỗng; giữ v1 để lùi lại nhanh.',
  },
  {
    id: 'middle-ops.search-sync-indexer-review',
    phase: 'middle-ops',
    lesson: 'search-sync',
    kind: 'review',
    prompt: 'Review indexer đồng bộ sản phẩm sang ES (Go, kafka-go + go-elasticsearch). Đánh dấu các dòng có lỗi.',
    lines: [
      'func (ix *Indexer) Run(ctx context.Context) error {',
      '    for {',
      '        m, err := ix.reader.FetchMessage(ctx)',
      '        if err != nil { return err }',
      '        ix.reader.CommitMessages(ctx, m)',
      '        var p Product',
      '        if err := ix.db.QueryRow(ctx, "SELECT id, name, price, version FROM products WHERE id=$1", string(m.Key)).',
      '            Scan(&p.ID, &p.Name, &p.Price, &p.Version); err != nil { return err }',
      '        res, err := ix.es.Index("products_v1", esutil.NewJSONReader(p),',
      '            ix.es.Index.WithDocumentID(string(m.Key)))',
      '        if err != nil || res.IsError() {',
      '            log.Printf("index %s failed: %v", m.Key, err)',
      '            continue',
      '        }',
      '    }',
      '}',
    ],
    bugs: [
      {
        line: 5,
        why: 'Commit offset trước khi ghi ES: indexer chết hoặc ES lỗi sau dòng này thì sự kiện đã bị đánh dấu xong, không bao giờ được giao lại.',
      },
      {
        line: 10,
        why: 'Không gửi version/version_type=external: lần ghi muộn (giao lại, backfill) có thể đè bản mới hơn.',
      },
      {
        line: 13,
        why: 'Lỗi ES (timeout, 429) chỉ log rồi bỏ qua: thay đổi bị mất vĩnh viễn. Phải trả lỗi/retry và không commit; riêng 409 mới được coi là thành công.',
      },
    ],
    explain:
      'Thứ tự đúng: fetch → đọc lại DB → ghi ES với WithVersion(p.Version) và WithVersionType("external") → nếu lỗi khác 409 thì retry/backoff (không commit) → commit offset. Ghi cứng "products_v1" cũng nên đổi thành danh sách writeIndices để reindex được, nhưng đó là vấn đề thiết kế chứ không làm sai dữ liệu hôm nay.',
  },
  {
    id: 'middle-ops.search-sync-backfill-time',
    phase: 'middle-ops',
    lesson: 'search-sync',
    kind: 'estimate',
    prompt:
      'Backfill 2 triệu sản phẩm sang products_v2: mỗi request bulk chứa 5.000 doc và mất trung bình 400 ms; chạy 4 worker song song, ES không bị nghẽn. Backfill mất khoảng bao nhiêu giây?',
    answer: 40,
    unit: 'giây',
    tolerance: 2,
    solution:
      '2.000.000 / 5.000 = 400 request bulk. 4 worker song song → 400 / 4 = 100 lượt nối tiếp. 100 × 0,4 s = 40 s (tức 50.000 doc/s). Thực tế thường chậm hơn vì merge segment và 429 khi đẩy quá mạnh; vì vậy đặt replicas 0, refresh -1 trong lúc nạp và có backoff khi gặp 429.',
  },
  {
    id: 'middle-ops.search-sync-open',
    phase: 'middle-ops',
    lesson: 'search-sync',
    kind: 'open',
    prompt: 'Bạn giữ dữ liệu sản phẩm trong PostgreSQL đồng bộ với Elasticsearch thế nào để không lệch, kể cả khi ES sự cố hay cần reindex?',
    answer:
      'Không dual write trong handler, vì DB và ES không có transaction chung. Ghi sự kiện bền cùng dữ liệu bằng transactional outbox, hoặc dùng CDC (Debezium đọc WAL) đẩy lên Kafka với key là product_id để giữ thứ tự theo sản phẩm. Indexer idempotent: đọc lại dòng mới nhất từ DB, ghi ES với version_type=external, coi 409 là thành công, chỉ commit offset sau khi ghi xong, lỗi thì retry nên sự cố chỉ thành độ trễ. Đo lag và đặt SLO; trang chi tiết và giỏ hàng luôn đọc giá từ DB. Reindex bằng index mới, ghi kép từ luồng sự kiện, backfill có version, chuyển alias nguyên tử. Thêm job đối chiếu version theo giờ làm lưới an toàn.',
    points: [
      'Không dual write: dùng outbox hoặc CDC để ghi bền "việc phải làm"',
      'Key Kafka = product_id để giữ thứ tự; at-least-once nên phải idempotent',
      'External version (và đọc lại DB) để bản cũ không đè bản mới',
      'Đo lag, eventual consistency cho search, tiền luôn đọc từ DB',
      'Reindex qua index mới + alias nguyên tử; job đối chiếu định kỳ',
    ],
  },

  /* ---------- payment-reconciliation ---------- */
  {
    id: 'middle-ops.recon-tz-pairs',
    phase: 'middle-ops',
    lesson: 'payment-reconciliation',
    kind: 'debug',
    prompt:
      'Job đối soát mới viết báo khoảng 3.700 "mình thiếu" và 3.900 "PSP thiếu" mỗi ngày, hầu hết là giao dịch 00:00–07:00 sáng giờ Việt Nam; giao dịch "thiếu" hôm nay lại có trong file của hôm trước hoặc hôm sau. PSP tính ngày theo UTC+7. Nguyên nhân khả dĩ nhất?',
    code: `SELECT * FROM payments WHERE created_at::date = $1;   -- $1 = '2026-11-29'
SHOW TimeZone;  -- UTC`,
    options: [
      {
        text: 'Webhook bị mất hàng loạt vào ban đêm',
        why: 'Webhook mất chỉ sinh "mình thiếu", không sinh cặp đối xứng "PSP thiếu", và giao dịch không thể "xuất hiện" ở file ngày khác.',
      },
      {
        text: 'PSP gửi file thiếu dòng',
        why: 'File thiếu thì chỉ có "PSP thiếu". Ở đây hai loại đi thành cặp, đúng bằng khoảng 7 giờ ở hai đầu ngày.',
      },
      {
        text: 'Ép created_at::date trong session UTC nên "ngày" của mình lệch 7 giờ so với ngày của PSP',
        correct: true,
        why: 'Ngày UTC 29 là 07:00 29/11 → 07:00 30/11 giờ Việt Nam. Sửa: lọc created_at >= \'2026-11-29 00:00+07\' AND created_at < \'2026-11-30 00:00+07\', không phụ thuộc TimeZone của session.',
      },
      {
        text: 'Cột created_at nên đổi sang timestamp without time zone',
        why: 'Làm tệ hơn: mất thông tin múi giờ. timestamptz là đúng, chỉ cần cắt ngày bằng khoảng có múi giờ rõ ràng.',
      },
    ],
  },
  {
    id: 'middle-ops.recon-pending-success',
    phase: 'middle-ops',
    lesson: 'payment-reconciliation',
    kind: 'tradeoff',
    prompt:
      'Đối soát phát hiện ORD-88104: sổ của mình PENDING (lời gọi charge timeout 30 s), file PSP ghi SUCCESS 640.000đ. Khách đã gọi CSKH hỏi vì sao bị trừ tiền mà đơn chưa xác nhận. Job nên làm gì?',
    options: [
      {
        text: 'Đánh dấu FAILED và yêu cầu khách thanh toán lại cho chắc',
        why: 'Khách bị trừ tiền lần hai: đây chính là nguồn sinh ra giao dịch trùng. Timeout là "không biết", không phải "thất bại".',
      },
      {
        text: 'Gọi API PSP truy vấn theo merchant_ref; nếu SUCCESS thì chuyển PENDING → SUCCESS qua state machine, ghi bút toán mới, rồi xác nhận đơn (hoặc hoàn tiền nếu hết hàng)',
        correct: true,
        why: 'Nguồn sự thật về tiền là PSP; xác minh bằng API rồi đi đúng luồng nghiệp vụ, có bút toán và dấu vết, an toàn khi chạy lặp.',
      },
      {
        text: 'UPDATE payments SET status=\'SUCCESS\' và sửa luôn ledger ngày 29 cho khớp',
        why: 'Kết quả trước mắt đúng nhưng mất dấu vết, đổi số của kỳ đã chốt, và bỏ qua các tác vụ nghiệp vụ như giữ hàng, gửi email.',
      },
      {
        text: 'Đưa vào hàng chờ người duyệt, chờ kế toán xử lý tay',
        why: 'An toàn nhưng chậm và tốn người cho một loại lệch máy kiểm chứng được; khách đã mất tiền nên cần xử lý nhanh bằng quy tắc tự động có trần.',
      },
    ],
  },
  {
    id: 'middle-ops.recon-auto-or-human',
    phase: 'middle-ops',
    lesson: 'payment-reconciliation',
    kind: 'multi',
    prompt: 'Trong các ngoại lệ đối soát sau, những trường hợp nào hợp lý để job TỰ ĐỘNG xử lý (có trần số lượng/số tiền)?',
    options: [
      {
        text: 'Mình PENDING, PSP SUCCESS: hỏi lại API PSP rồi chuyển trạng thái',
        correct: true,
        why: 'Sự thật kiểm chứng được bằng máy, hành động đi theo state machine và idempotent.',
      },
      {
        text: 'PSP có hai giao dịch SUCCESS cùng merchant_ref: hoàn giao dịch thừa với Idempotency-Key theo psp_txn_id',
        correct: true,
        why: 'Rõ ràng là trừ trùng; idempotency key bảo đảm chạy lại không hoàn hai lần.',
      },
      {
        text: 'Phí PSP thu 2,6% thay vì 1,1% theo hợp đồng trên 1.140 giao dịch thẻ quốc tế',
        why: 'Có thể là PSP sai, cũng có thể hợp đồng có phụ phí mà mình chưa nhập. Cần kế toán đối chiếu hợp đồng và có thể khiếu nại PSP.',
      },
      {
        text: 'Mình ghi SUCCESS nhưng PSP không có giao dịch (không phải giao dịch sát nửa đêm)',
        why: 'Dấu hiệu bug nghiêm trọng hoặc gian lận: đã giao hàng mà không có tiền. Phải báo động và người điều tra, không được "tự sửa" cho khớp.',
      },
      {
        text: 'Nạp tiền vào tài khoản ảo gắn 1-1 với một ví, webhook bị mất, API PSP xác nhận SUCCESS',
        correct: true,
        why: 'Biết chắc chủ của khoản tiền và đã xác minh; ghi nhận bằng bút toán. Nếu VA không ánh xạ được tới ai thì mới cần người.',
      },
    ],
  },
  {
    id: 'middle-ops.recon-job-review',
    phase: 'middle-ops',
    lesson: 'payment-reconciliation',
    kind: 'review',
    prompt: 'Review script đối soát chạy mỗi đêm (PostgreSQL, session TimeZone = UTC). Đánh dấu các dòng có lỗi.',
    lines: [
      'CREATE TEMP TABLE ours AS SELECT * FROM payments',
      "  WHERE created_at::date = '2026-11-29';",
      'COPY psp_settlement FROM STDIN WITH (FORMAT csv, HEADER true);',
      'INSERT INTO recon_results (business_date, match_key, kind)',
      "SELECT '2026-11-29', o.merchant_ref, 'STATUS'",
      '  FROM ours o JOIN psp_settlement s ON s.merchant_ref = o.merchant_ref',
      '  WHERE o.status <> s.status;',
      "UPDATE ledger_entries SET debit = s.fee",
      '  FROM psp_settlement s',
      "  WHERE ledger_entries.reason = 'fee ' || s.merchant_ref AND ledger_entries.debit <> s.fee;",
      "SELECT sum(debit) - sum(credit) FROM ledger_entries;",
    ],
    bugs: [
      {
        line: 2,
        why: 'Ép ::date trong session UTC: ngày bị lệch 7 giờ so với ngày của PSP (UTC+7), sinh hàng nghìn ngoại lệ giả.',
      },
      {
        line: 6,
        why: 'INNER JOIN chỉ giữ dòng có ở cả hai phía: "mình thiếu" (webhook mất) và "PSP thiếu" biến mất khỏi kết quả. Cần FULL OUTER JOIN.',
      },
      {
        line: 8,
        why: 'Sửa đè ledger cho khớp PSP: mất dấu vết, đổi số kỳ đã chốt, xoá bằng chứng để đòi PSP. Phải thêm bút toán điều chỉnh có lý do và người duyệt.',
      },
    ],
    explain:
      'Cắt ngày bằng khoảng timestamptz theo giờ PSP; FULL OUTER JOIN và lọc dòng thiếu một phía, lệch trạng thái, lệch tiền/phí, cộng truy vấn GROUP BY merchant_ref HAVING count(*) > 1 để bắt trừ trùng; ghi recon_results với PRIMARY KEY (business_date, match_key) và ON CONFLICT để chạy lại không nhân bản; điều chỉnh bằng INSERT bút toán cân Nợ/Có.',
  },
  {
    id: 'middle-ops.recon-false-alarms',
    phase: 'middle-ops',
    lesson: 'payment-reconciliation',
    kind: 'estimate',
    prompt:
      'Shop có 50.000 giao dịch/ngày, khoảng 8% rơi vào khung 00:00–07:00 sáng giờ Việt Nam (lượng mỗi ngày gần như nhau). Job đối soát cắt ngày theo UTC trong khi PSP cắt theo UTC+7. Mỗi ngày job sinh ra khoảng bao nhiêu ngoại lệ giả (tính cả "mình thiếu" và "PSP thiếu")?',
    answer: 8000,
    unit: 'ngoại lệ',
    tolerance: 1.5,
    solution:
      'Ngày UTC = 07:00 hôm nay → 07:00 hôm sau giờ Việt Nam. Đầu ngày: giao dịch 00:00–07:00 hôm nay có trong file PSP nhưng không có trong sổ đã lọc → ~8% × 50.000 = 4.000 "mình thiếu". Cuối ngày: giao dịch 00:00–07:00 hôm sau có trong sổ đã lọc nhưng không có trong file → thêm ~4.000 "PSP thiếu". Tổng ≈ 8.000, gấp hàng trăm lần số ngoại lệ thật (vài chục), đủ để vùi lấp chúng.',
  },
  {
    id: 'middle-ops.recon-fix-order',
    phase: 'middle-ops',
    lesson: 'payment-reconciliation',
    kind: 'order',
    prompt: 'Xử lý một ngoại lệ "mình PENDING, PSP SUCCESS" theo cách kiểm toán được và chạy lại an toàn. Xếp các bước theo thứ tự.',
    steps: [
      'Ghi ngoại lệ vào recon_results với khoá (business_date, match_key), trạng thái OPEN',
      'Kiểm tra quy tắc tự động và trần số lượng/số tiền của ngày',
      'Gọi API PSP truy vấn theo merchant_ref để xác minh SUCCESS',
      'Trong một transaction: chuyển PENDING → SUCCESS (payment_events) và INSERT bút toán cân Nợ/Có có lý do',
      'Xác nhận đơn hoặc hoàn tiền nếu đơn không còn giao được',
      'Đánh dấu recon_results là AUTO_FIXED',
    ],
    explain:
      'Ghi nhận ngoại lệ trước để có dấu vết và để lần chạy lại nhận ra nó. Kiểm trần trước khi hành động để một bug không lan ra hàng nghìn giao dịch. Xác minh với PSP rồi mới đổi tiền trong sổ; trạng thái và bút toán đổi cùng một transaction. Hành động nghiệp vụ (xác nhận đơn/hoàn) sau khi sổ đã đúng; đóng ngoại lệ cuối cùng để nếu chết giữa chừng, lần chạy sau làm tiếp.',
  },
  {
    id: 'middle-ops.recon-open',
    phase: 'middle-ops',
    lesson: 'payment-reconciliation',
    kind: 'open',
    prompt: 'Thiết kế job đối soát hằng ngày giữa hệ thống thanh toán của bạn và cổng thanh toán. Những điểm nào bạn coi là bắt buộc?',
    answer:
      'Lấy file quyết toán của PSP, kiểm checksum và số dòng trước khi dùng. Cắt ngày của mình đúng theo múi giờ PSP bằng khoảng timestamptz. Ghép theo mã tham chiếu (merchant_ref, psp_txn_id) bằng hash map + stream hoặc COPY rồi FULL OUTER JOIN, phân loại khớp, lệch trạng thái, mình thiếu, PSP thiếu, lệch tiền/phí, trùng; giao dịch sát nửa đêm chờ file ngày sau. Tự sửa có quy tắc và có trần cho nhóm kiểm chứng được (hỏi lại API PSP, hoàn giao dịch trùng bằng idempotency key), còn lại vào hàng chờ người duyệt. Không sửa đè: mọi điều chỉnh là bút toán mới cân Nợ/Có, có lý do và người duyệt. Job idempotent theo (ngày, mã). Theo dõi tỉ lệ khớp, số ngoại lệ mở, tuổi ngoại lệ, và đối soát tiếp với sao kê ngân hàng khi tiền về.',
    points: [
      'Cắt ngày đúng múi giờ PSP; xử lý giao dịch sát nửa đêm',
      'Ghép theo mã tham chiếu, FULL OUTER JOIN, đủ các loại lệch kể cả trùng',
      'Tự sửa có kiểm chứng và có trần; phần còn lại cho người duyệt',
      'Bút toán điều chỉnh sổ kép, không UPDATE/DELETE sổ',
      'Idempotent khi chạy lại; có số đo và cảnh báo',
    ],
  },
];
