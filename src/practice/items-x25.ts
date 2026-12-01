import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x25). */
export const ITEMS_X25: PracticeItem[] = [
  /* ================= collab-editing ================= */
  {
    id: 'senior-ops.collab-ot-transform-index',
    phase: 'senior-ops',
    lesson: 'collab-editing',
    kind: 'predict',
    prompt:
      'Server OT đang ở rev 4 với tài liệu "ABCDE" (sau r4). r4 là del(1) của Xuân (xoá chữ B). Yên gửi lên {rev: 3, op: ins(4, "Z")}: ở bản rev 3 "ABCDE" của Yên, Z được chèn giữa D và E. Server sẽ áp thao tác nào?',
    code: `log: r4 = del(1)          // Xuân, đã áp
in : {rev: 3, op: ins(4,'Z'), client: "yen#3", seq: 9}`,
    options: [
      {
        text: "ins(4,'Z') nguyên văn, vì chỉ số do client gửi là chỉ số đúng",
        why: 'Chỉ số 4 được tính trên bản rev 3. Sau r4 mọi ký tự phía sau B dịch trái một ô; áp nguyên văn sẽ chèn Z sau E, lạc chỗ. Đây chính là lỗi của cách chỉ số thô.',
      },
      {
        text: "Từ chối với 409 vì rev của client cũ hơn rev server",
        why: 'Đó là khoá lạc quan, không phải OT. OT sinh ra để không phải từ chối: thao tác cũ được biến đổi cho khớp ngữ cảnh mới.',
      },
      {
        text: "ins(5,'Z'), vì đã có thêm một thao tác nên chỉ số tăng 1",
        why: 'Hướng dịch phụ thuộc loại thao tác chen vào: chèn phía trước thì +1, xoá phía trước thì −1. Ở đây là xoá.',
      },
      {
        text: "ins(3,'Z'): transform qua r4, vì xoá ở vị trí 1 nằm trước vị trí 4 nên chỉ số lùi 1",
        correct: true,
        why: 'Server lấy log[3:] = [r4] và biến đổi: ins qua del có b.pos (1) < a.pos (4) nên pos−1. Trên "ACDE", ins(3) chèn Z giữa D và E, đúng ý Yên.',
      },
    ],
  },
  {
    id: 'senior-ops.collab-ot-multi-instance',
    phase: 'senior-ops',
    lesson: 'collab-editing',
    kind: 'debug',
    prompt:
      'Dịch vụ soạn thảo dùng OT với server làm sequencer, chạy ổn trên 1 instance. Sau khi scale lên 3 instance sau load balancer round-robin, metric doc_divergence_total (client gửi hash lệch với server) tăng vọt, nhưng chỉ ở tài liệu có nhiều người cùng mở. Nguyên nhân gốc là gì?',
    options: [
      {
        text: 'WebSocket qua load balancer bị đứt nhiều hơn, client gửi lặp thao tác',
        why: 'Gửi lặp xử lý được bằng (client, seq). Và nó không giải thích vì sao chỉ tài liệu nhiều người mở mới lệch.',
      },
      {
        text: 'Mỗi instance tự gán rev cho cùng một tài liệu, nên có tới 3 lịch sử song song; thao tác bị transform theo log khác nhau',
        correct: true,
        why: 'OT cần đúng một sequencer cho mỗi tài liệu. Round-robin đưa người của doc-42 vào nhiều instance; mỗi nơi có rev và log riêng. Sửa: route sticky theo doc id (consistent hashing hoặc bảng owner có lease).',
      },
      {
        text: 'Hàm transform sai ở ca hai lệnh chèn cùng vị trí',
        why: 'Lỗi transform thì cũng lệch trên 1 instance. Triệu chứng xuất hiện đúng lúc scale ra nhiều instance.',
      },
      {
        text: 'Postgres không chịu nổi số INSERT vào doc_ops nên mất op',
        why: 'Ghi lỗi sẽ thấy lỗi DB và không có ack; không tự sinh ra lệch hash giữa client và server.',
      },
    ],
  },
  {
    id: 'senior-ops.collab-crdt-properties',
    phase: 'senior-ops',
    lesson: 'collab-editing',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ phát biểu đúng về CRDT cho chuỗi văn bản (kiểu RGA/YATA như Yjs, Automerge).',
    options: [
      {
        text: 'Các replica nhận cùng tập thao tác theo thứ tự khác nhau vẫn ra cùng kết quả',
        correct: true,
        why: 'Hợp nhất giao hoán: mỗi ký tự có id ổn định, chèn cùng gốc được xếp theo quy tắc tất định trên id.',
      },
      {
        text: 'Nhận lại một update đã có không làm hỏng tài liệu',
        correct: true,
        why: 'Idempotent: id đã có thì bỏ qua. Nhờ vậy kết nối lại và gửi lại thoải mái.',
      },
      {
        text: 'Tombstone dọn hẳn được ngay khi người xoá đã đồng bộ lên server',
        why: 'Phải chờ mọi replica đã thấy lệnh xoá (ổn định nhân quả). Một client offline còn có thể gửi thao tác chèn "sau" ký tự đã xoá.',
      },
      {
        text: 'Kết quả hội tụ luôn đúng ý nghĩa mà cả hai người mong muốn',
        why: 'Hội tụ là tính chất toán học: mọi bản giống nhau. Hai người cùng sửa một từ theo hai cách vẫn có thể ra một từ lạ.',
      },
      {
        text: 'Vẫn cần server để lưu bền, kiểm quyền và giới hạn kích thước, dù không cần server để xếp thứ tự',
        correct: true,
        why: 'Server trong Yjs/Hocuspocus là relay + lưu + phân quyền. Không có nó thì không ai giữ tài liệu cho người đến sau.',
      },
      {
        text: 'Mỗi tài liệu cần đúng một sequencer, nên phải route sticky theo doc id',
        why: 'Đó là yêu cầu của OT. CRDT không cần thứ tự toàn cục, có thể fan-out qua pub/sub từ instance bất kỳ.',
      },
    ],
  },
  {
    id: 'senior-ops.collab-open-doc-order',
    phase: 'senior-ops',
    lesson: 'collab-editing',
    kind: 'order',
    prompt:
      'Client của Bob mất mạng 2 phút, có 6 thao tác chưa được ack trong hàng chờ, rồi kết nối lại tới server OT (vừa được chọn làm owner mới của tài liệu sau khi instance cũ chết). Xếp các bước theo đúng thứ tự.',
    steps: [
      'Instance mới giành lease owner của doc-42',
      'Nạp snapshot mới nhất của doc-42 từ DB',
      'Nạp và áp các op có rev lớn hơn rev của snapshot',
      'Bob nâng cấp WebSocket, server kiểm quyền editor trên doc-42',
      'Bob gửi lại 6 op chờ ack kèm rev gốc và (client, seq)',
      'Server bỏ các op có (client, seq) đã có, transform phần còn lại qua log rồi ack',
    ],
    explain:
      'Phải có đúng một owner trước khi nạp trạng thái (tránh hai sequencer). Trạng thái = snapshot + log sau snapshot. Chỉ sau khi trạng thái sẵn sàng mới nhận kết nối có kiểm quyền. Client gửi lại hàng chờ với (client, seq) để server khử trùng các op đã ghi trước khi instance cũ chết, phần còn lại được transform từ rev gốc.',
  },
  {
    id: 'senior-ops.collab-presence-fanout',
    phase: 'senior-ops',
    lesson: 'collab-editing',
    kind: 'estimate',
    prompt:
      'Một buổi họp toàn công ty: 80 người cùng mở một tài liệu. Mỗi client gửi vị trí con trỏ 10 lần/giây, server phát mỗi tin cho tất cả người còn lại, không gom. Server phải gửi đi khoảng bao nhiêu tin presence mỗi giây cho riêng tài liệu này?',
    answer: 63_200,
    unit: 'tin/giây',
    solution:
      'Tin vào: 80 × 10 = 800 tin/giây. Mỗi tin phát cho 79 người còn lại: 800 × 79 = 63.200 tin/giây gửi ra. Gom theo nhịp 100 ms (mỗi người nhận 1 gói/100 ms chứa mọi con trỏ đã đổi) đưa số tin gửi ra về 80 × 10 = 800 gói/giây; thêm chỉ gửi khi con trỏ đổi thì còn ít hơn. Presence không cần bền nên không ghi DB.',
  },
  {
    id: 'senior-ops.collab-review-server',
    phase: 'senior-ops',
    lesson: 'collab-editing',
    kind: 'review',
    prompt:
      'Review handler WebSocket của server OT (Node, ws + pg). doc.log[i] là thao tác tạo ra rev i+1; client gửi m.rev là rev nó đã thấy. Đánh dấu các dòng có lỗi.',
    lines: [
      'wss.on("connection", async (ws, req) => {',
      '  const docId = docIdFrom(req.url), user = await auth(req);',
      '  if (!(await acl.canView(user, docId))) return ws.close(4403, "forbidden");',
      '  const doc = await docs.open(docId);',
      '  ws.on("message", (raw) => doc.serial(async () => {',
      '    const m = JSON.parse(raw.toString());',
      '    if (m.type === "cursor") {',
      '      await pool.query("INSERT INTO cursors(doc_id, user_id, pos) VALUES ($1,$2,$3)", [docId, user.id, m.pos]);',
      '      return doc.broadcast(m, ws);',
      '    }',
      '    let op = m.op;',
      '    for (const past of doc.log.slice(m.rev + 1)) op = transform(op, past);',
      '    doc.text = apply(doc.text, op); doc.rev += 1; doc.log.push(op);',
      '    await pool.query("INSERT INTO doc_ops(doc_id, rev, client, seq, op) VALUES ($1,$2,$3,$4,$5)",',
      '      [docId, doc.rev, m.client, m.seq, op]);',
      '    ws.send(JSON.stringify({ type: "ack", rev: doc.rev, seq: m.seq }));',
      '    doc.broadcast({ type: "op", rev: doc.rev, op }, ws);',
      '  }));',
      '});',
    ],
    bugs: [
      {
        line: 3,
        why: 'Chỉ kiểm quyền xem lúc kết nối, và không có chỗ nào kiểm quyền sửa trên từng op: viewer tự gửi thông điệp op là sửa được tài liệu.',
      },
      {
        line: 8,
        why: 'Presence ghi DB mỗi lần con trỏ di chuyển: 50 người × 10 lần/giây = 500 INSERT/giây cho một tài liệu, cho dữ liệu không cần bền. Presence chỉ nên giữ trong bộ nhớ và phát đi.',
      },
      {
        line: 12,
        why: 'Lệch một: client đã thấy rev m.rev nghĩa là đã thấy log[0..m.rev-1]; các op cần transform là log.slice(m.rev). slice(m.rev + 1) bỏ sót op ngay sau, làm tài liệu phân kỳ.',
      },
    ],
    explain:
      'Kiểm canEdit trên mỗi op (và đóng socket khi bị thu hồi quyền); presence không ghi DB, gom theo nhịp 100 ms; transform qua doc.log.slice(m.rev). Nên thêm khử trùng theo (client, seq) trước khi transform. Ack và broadcast nằm trong doc.serial nên giữ đúng thứ tự rev.',
  },
  {
    id: 'senior-ops.collab-offline-notes-choice',
    phase: 'senior-ops',
    lesson: 'collab-editing',
    kind: 'tradeoff',
    prompt:
      'Ứng dụng ghi chú cho kỹ sư hiện trường: dùng trên điện thoại và laptop, thường mất sóng nhiều giờ, đôi khi hai thiết bị cùng sửa một ghi chú lúc offline; đồng bộ qua server khi có mạng, và muốn đồng bộ trực tiếp giữa hai máy trong mạng LAN. Chọn mô hình hợp nhất nào?',
    options: [
      {
        text: 'OT với server làm sequencer, như Google Docs',
        why: 'OT dựa vào server xếp thứ tự; offline nhiều giờ nghĩa là transform một lô dài qua log dài, log phải được giữ đủ lâu, và không đồng bộ ngang hàng được nếu không có TP2.',
      },
      {
        text: 'Last-write-wins theo từng ghi chú, dùng thời điểm sửa của thiết bị',
        why: 'Hai thiết bị cùng sửa một ghi chú offline thì một bên mất toàn bộ chỉnh sửa; đồng hồ thiết bị còn có thể lệch.',
      },
      {
        text: 'CRDT cho văn bản (Yjs/Automerge), đồng bộ bằng state vector qua server hoặc ngang hàng',
        correct: true,
        why: 'Hợp nhất giao hoán, idempotent, không cần ai xếp thứ tự: hợp offline lâu và P2P. Trả giá bằng metadata/tombstone, cần snapshot nén định kỳ.',
      },
      {
        text: 'Khoá ghi chú khi một thiết bị mở để sửa',
        why: 'Thiết bị offline không xin hay trả khoá được; khoá hết hạn thì quay lại bài toán xung đột.',
      },
    ],
  },
  {
    id: 'senior-ops.collab-design-open',
    phase: 'senior-ops',
    lesson: 'collab-editing',
    kind: 'open',
    prompt:
      'Thiết kế backend cho tính năng soạn thảo cộng tác thời gian thực (tới 100 người một tài liệu, hàng trăm nghìn tài liệu). Bạn chọn OT hay CRDT, lưu trữ và scale thế nào, và đo gì để biết nó chạy đúng?',
    answer:
      'Client áp thao tác ngay ở máy mình, gửi qua WebSocket. Nếu chọn OT: một sequencer cho mỗi tài liệu, route sticky theo doc id với lease owner, server transform thao tác cũ theo log và gán rev; client giữ hàng chờ ack. Nếu cần offline lâu hoặc P2P thì chọn CRDT (Yjs): server chỉ relay + lưu, fan-out qua pub/sub được. Lưu op log append-only có (client, seq) duy nhất để khử trùng, snapshot mỗi vài trăm op, mở tài liệu = snapshot + đuôi log. Presence đi đường riêng, không lưu, có throttle. Kiểm quyền theo tài liệu trên từng op, giới hạn kích thước tài liệu, thông điệp và tốc độ. Đo: checksum định kỳ giữa client và server, độ trễ gửi→ack, kích thước log từ snapshot cuối, số lần client phải tải lại.',
    points: [
      'Áp cục bộ ngay, hợp nhất bằng OT (sequencer duy nhất/tài liệu) hoặc CRDT (giao hoán, hợp offline)',
      'Op log + snapshot định kỳ, khử trùng bằng (client, seq)',
      'Scale: sticky theo doc id với lease (OT) hoặc pub/sub (CRDT)',
      'Presence không bền, có throttle; quyền và giới hạn trên từng op',
      'Đo hội tụ bằng checksum, độ trễ ack, số lần tải lại',
    ],
  },

  /* ================= live-data-migration ================= */
  {
    id: 'senior-ops.ldm-backfill-before-cdc',
    phase: 'senior-ops',
    lesson: 'live-data-migration',
    kind: 'predict',
    prompt:
      'Team chép bảng orders từ MySQL sang Postgres: chạy job backfill theo khoảng id trong 18 giờ, xong mới bật Debezium với snapshot.mode = no_data (bắt đầu từ vị trí binlog hiện tại). Shadow read sau đó sẽ thấy gì?',
    options: [
      {
        text: 'Lệch trên các dòng bị sửa/xoá trong 18 giờ backfill (nhất là khúc id chép sớm), và CDC không bao giờ tự sửa được',
        correct: true,
        why: 'Phải ghi lại vị trí log (hoặc bật CDC) TRƯỚC khi backfill. Phát lại log từ điểm đó lên bản chép "mờ" mới cho ra trạng thái đúng. Bật sau thì khoảng giữa bị mất vĩnh viễn, chỉ có backfill lại mới sửa.',
      },
      {
        text: 'Không lệch gì, vì backfill đã chép mọi dòng và CDC lo phần còn lại',
        why: 'Backfill chép khúc id thấp từ 18 giờ trước. Mọi thay đổi trên khúc đó sau khi nó được chép, và trước khi CDC bật, không còn ai mang sang.',
      },
      {
        text: 'Chỉ lệch trong vài giây đầu, tới khi CDC lag về 0',
        why: 'Lag về 0 nghĩa là CDC đã áp hết những gì nó đọc. Nó chưa từng đọc các thay đổi xảy ra trước vị trí bắt đầu.',
      },
      {
        text: 'Debezium từ chối khởi động vì bảng đích đã có dữ liệu',
        why: 'Debezium không biết gì về bảng đích; nó chỉ đọc nguồn và ghi vào Kafka.',
      },
    ],
  },
  {
    id: 'senior-ops.ldm-shadow-7h',
    phase: 'senior-ops',
    lesson: 'live-data-migration',
    kind: 'debug',
    prompt:
      'Shadow read giữa MySQL 5.7 (nguồn) và Postgres (đích) báo lệch created_at trên gần như mọi dòng, kể cả đơn từ 3 năm trước. Cột MySQL là DATETIME, cột Postgres là timestamptz. Nguyên nhân khả dĩ nhất?',
    code: `shadow_mismatch id=1022 field=created_at mysql=2023-04-02T09:12:03+07:00 pg=2023-04-02T16:12:03+07:00
shadow_mismatch id=8812345 field=created_at mysql=2026-11-20T21:40:11+07:00 pg=2026-11-21T04:40:11+07:00
shadow_mismatch_total{field="created_at"} 1204330   shadow_match_total 1981004`,
    options: [
      {
        text: 'CDC đang lag 7 giờ',
        why: 'Lag làm lệch các dòng mới đổi, không làm lệch đơn 3 năm tuổi, và không làm lệch đúng một khoảng 7 giờ trên giá trị thời gian.',
      },
      {
        text: 'Đồng hồ của máy Postgres chạy nhanh 7 giờ',
        why: 'Giờ hệ thống không đổi giá trị đã lưu trong cột; created_at được chép từ MySQL chứ không lấy now() của Postgres.',
      },
      {
        text: 'Cài đặt TimeZone của session Postgres sai, chỉ cần đổi sang Asia/Ho_Chi_Minh',
        why: 'TimeZone của session chỉ đổi cách hiển thị timestamptz, không đổi thời điểm đã lưu. Log so hai thời điểm đã quy về cùng +07 mà vẫn lệch 7 giờ, nên giá trị lưu đã sai.',
      },
      {
        text: 'DATETIME (giờ VN, không có múi giờ) bị đọc như UTC khi chép sang, nên mọi thời điểm lưu trong Postgres trễ đúng 7 giờ',
        correct: true,
        why: 'Lệch cố định đúng 25.200 giây trên mọi dòng là dấu hiệu lỗi ánh xạ múi giờ. Sửa hàm chuyển đổi ở cả backfill và sink, rồi backfill lại cột. Shadow read bắt được khi người dùng vẫn đọc MySQL.',
      },
    ],
  },
  {
    id: 'senior-ops.ldm-cutover-checklist',
    phase: 'senior-ops',
    lesson: 'live-data-migration',
    kind: 'multi',
    prompt:
      'Theo cách CDC + shadow read, sắp chuyển nguồn ghi từ MySQL sang Postgres. Chọn TẤT CẢ việc phải đúng/phải làm trước hoặc ngay trong lúc đổi cờ ghi.',
    options: [
      {
        text: 'Chặn ghi ở MySQL (super_read_only) rồi chờ GTID cuối sink đã áp bằng gtid_executed của nguồn',
        correct: true,
        why: 'Đổi cờ khi còn lag thì các thay đổi cuối chưa sang sẽ bị ghi đè hoặc mất. Ngắt vài giây là cái giá cho một thời điểm chuyển rõ ràng.',
      },
      {
        text: 'setval identity của Postgres vượt max(id) đã chép sang',
        correct: true,
        why: 'Dữ liệu chép sang có id nhưng sequence vẫn ở 1: INSERT đầu tiên trùng khoá.',
      },
      {
        text: 'Đường CDC ngược Postgres → MySQL sẵn sàng bật ngay sau khi đổi cờ',
        correct: true,
        why: 'Đó là đường lui. Không có nó, sau vài phút Postgres đã có dữ liệu MySQL không có, và rollback thành mất dữ liệu.',
      },
      {
        text: 'Tắt binlog trên MySQL để giảm tải trong lúc chuyển',
        why: 'Đổi binlog cần restart và cắt đứt CDC; cũng phá luôn replica. Không có lý do gì để đụng vào nó lúc này.',
      },
      {
        text: 'Xoá bản backup cũ của MySQL để giải phóng đĩa cho Postgres',
        why: 'Backup là lưới an toàn cuối cùng; chỉ xoá theo chính sách lưu trữ sau khi tắt hệ cũ và đã thử khôi phục bản cuối.',
      },
      {
        text: 'Shadow read nhiều ngày liền chỉ còn lệch trong cửa sổ lag, đối chiếu băm theo khúc khớp',
        correct: true,
        why: 'Đây là tiêu chí qua cửa: bằng chứng hai bên giống nhau về giá trị chứ không chỉ về số dòng.',
      },
    ],
  },
  {
    id: 'senior-ops.ldm-phase-order',
    phase: 'senior-ops',
    lesson: 'live-data-migration',
    kind: 'order',
    prompt: 'Xếp các pha của một cuộc di chuyển bảng lớn từ MySQL sang Postgres bằng CDC theo đúng thứ tự.',
    steps: [
      'Bật Debezium, ghi lại vị trí binlog, sự kiện xếp hàng trong Kafka',
      'Backfill theo khoảng khoá chính từ replica, throttle theo replication lag',
      'Mở sink, CDC đuổi kịp tới lag dưới 1 giây',
      'Shadow read: đọc cả hai, trả MySQL, so sánh và sửa ánh xạ',
      'Chuyển đọc 1% → 100% qua cờ theo route',
      'Ngắt ghi vài giây, chờ lag 0, đổi nguồn ghi, bật CDC ngược',
      'Theo dõi một chu kỳ nghiệp vụ rồi tắt MySQL',
    ],
    explain:
      'CDC phải bắt đầu trước backfill để không hở khoảng thay đổi. Sink chỉ áp sau backfill để phát lại log đè lên bản chép mờ. Shadow read cần dữ liệu đã theo kịp. Chuyển đọc trước ghi vì đọc lui được ngay bằng cờ. Chuyển ghi là bước khó lui nhất nên đi sau cùng, kèm CDC ngược. Tắt hệ cũ khi đã qua một chu kỳ cuối tháng.',
  },
  {
    id: 'senior-ops.ldm-cdc-catchup',
    phase: 'senior-ops',
    lesson: 'live-data-migration',
    kind: 'estimate',
    prompt:
      'Backfill chạy 20 giờ, trong lúc đó nguồn nhận trung bình 4.000 ghi/giây và mọi thay đổi xếp hàng trong Kafka (sink tạm dừng). Sau đó mở sink, sink áp được 16.000 sự kiện/giây, nguồn vẫn ghi 4.000/giây. Cần khoảng bao nhiêu giờ để hàng đợi về gần 0?',
    answer: 6.7,
    unit: 'giờ',
    solution:
      'Sự kiện dồn: 4.000 × 20 × 3.600 = 288 triệu. Hàng đợi chỉ giảm theo hiệu số: 16.000 − 4.000 = 12.000 sự kiện/giây. 288.000.000 / 12.000 = 24.000 giây ≈ 6,7 giờ. Lỗi hay gặp là chia cho 16.000 (ra 5 giờ) mà quên nguồn vẫn đang ghi. Đây cũng là lý do Kafka/binlog phải giữ dữ liệu lâu hơn backfill + thời gian đuổi kịp.',
  },
  {
    id: 'senior-ops.ldm-review-shadow',
    phase: 'senior-ops',
    lesson: 'live-data-migration',
    kind: 'review',
    prompt:
      'Review repository đọc đơn hàng đang trong pha shadow read và chuyển đọc dần (Go). MySQL là nguồn chân lý; created_at bên MySQL được parse theo Asia/Ho_Chi_Minh, bên Postgres trả về UTC; total là decimal. Đánh dấu các dòng có lỗi.',
    lines: [
      'func (r *Repo) Get(ctx context.Context, id int64) (*Order, error) {',
      '\twant, err := r.mysql.Get(ctx, id)',
      '\tif err != nil { return nil, err }',
      '\tif r.flags.Enabled("orders:shadow") {',
      '\t\tgot, err := r.pg.Get(ctx, id)',
      '\t\tif err != nil { return nil, err }',
      '\t\tif want.CreatedAt.Format("2006-01-02 15:04:05") != got.CreatedAt.Format("2006-01-02 15:04:05") {',
      '\t\t\tmismatch.WithLabelValues("created_at").Inc()',
      '\t\t}',
      '\t\tif want.Total.String() != got.Total.String() {',
      '\t\t\tmismatch.WithLabelValues("total").Inc()',
      '\t\t}',
      '\t}',
      '\tif r.flags.Percent("orders:read_pg") > rand.Intn(100) {',
      '\t\treturn r.pg.Get(ctx, id)',
      '\t}',
      '\treturn want, nil',
      '}',
    ],
    bugs: [
      {
        line: 6,
        why: 'Lỗi của đường đọc bóng lan ra người dùng: Postgres chậm hay sập là API đơn hàng lỗi, dù MySQL vẫn ổn. Đọc bóng phải bất đồng bộ, timeout riêng, nuốt lỗi và chỉ đếm metric.',
      },
      {
        line: 7,
        why: 'Format in theo múi giờ của từng giá trị: 09:00 (+07) và 02:00 (UTC) là cùng thời điểm nhưng chuỗi khác nhau, sinh lệch giả trên mọi dòng. So bằng Equal (cùng thời điểm).',
      },
      {
        line: 10,
        why: 'So chuỗi của decimal: "125000.0000" và "125000" bằng nhau về giá trị nhưng khác scale, lại sinh lệch giả. So bằng Equal/Cmp trên số.',
      },
      {
        line: 14,
        why: 'Chia lưu lượng bằng rand mỗi request: cùng một đơn lúc đọc MySQL lúc đọc Postgres, người dùng thấy dữ liệu nhảy qua lại khi có lag. Chia theo id (hash(id) % 100) để ổn định.',
      },
    ],
    explain:
      'Đường đọc bóng chạy trong goroutine với context riêng (timeout 200 ms), bỏ qua dòng vừa đổi trong cửa sổ lag, so sau khi chuẩn hoá (Equal cho thời điểm và decimal), ghi metric theo field và log id lệch. Chia đọc theo id % 100 và kiểm cờ read_pg trước khi đọc MySQL để không tốn hai lần đọc.',
  },
  {
    id: 'senior-ops.ldm-cutover-tradeoff',
    phase: 'senior-ops',
    lesson: 'live-data-migration',
    kind: 'tradeoff',
    prompt:
      'Đã đọc 100% từ Postgres, CDC MySQL → Postgres lag 0,4 s, 5.000 ghi/giây, SLO cho phép ghi chậm/thử lại tối đa 10 giây. Chuyển nguồn ghi thế nào?',
    options: [
      {
        text: 'Đổi cờ ghi sang Postgres ngay lập tức, không dừng gì, vì lag chỉ 0,4 giây',
        why: 'Trong 0,4 s đó có ~2.000 thay đổi chưa sang. Sink áp chúng sau khi app đã ghi Postgres, ghi đè dữ liệu mới bằng dữ liệu cũ; hoặc trùng khoá.',
      },
      {
        text: 'Chuyển sang ghi kép từ app (Postgres trước, MySQL sau) trong vài tuần rồi mới tắt',
        why: 'Ghi kép không có thứ tự chung giữa hai DB và lệch khi một bên lỗi. Đã có CDC thì dùng CDC ngược cho đường lui.',
      },
      {
        text: 'Chặn ghi MySQL vài giây, chờ GTID sink = nguồn, setval, đổi cờ ghi, rồi bật CDC ngược Postgres → MySQL',
        correct: true,
        why: 'Có một thời điểm chuyển rõ ràng không hai bên cùng nhận ghi; ~5–10 giây chờ nằm trong SLO; CDC ngược giữ đường lui.',
      },
      {
        text: 'Dump MySQL lần cuối rồi nạp đè vào Postgres để chắc chắn khớp',
        why: 'Dump 2 TB mất hàng giờ, đúng thứ downtime mà cả dự án muốn tránh.',
      },
    ],
  },
  {
    id: 'senior-ops.ldm-plan-open',
    phase: 'senior-ops',
    lesson: 'live-data-migration',
    kind: 'open',
    prompt:
      'Bạn được giao chuyển bảng orders 2 TB đang nhận 5.000 ghi/giây từ MySQL 5.7 sang PostgreSQL, downtime ghi tối đa vài giây. Trình bày kế hoạch, cách chứng minh dữ liệu đúng trước khi chuyển, và đường lui.',
    answer:
      'Dựng schema đích với ánh xạ kiểu có lý do (DATETIME/timezone, decimal, collation, enum, zero-date) và kiểm dữ liệu nguồn. Bật Debezium đọc binlog từ replica, ghi lại vị trí trước khi backfill; backfill theo khoảng khoá chính có throttle theo replication lag; mở sink upsert để CDC đuổi kịp, đo lag theo source.ts_ms và GTID. Chứng minh đúng bằng shadow read (trả MySQL, so Postgres sau chuẩn hoá, metric theo field) cộng băm theo khúc toàn bảng; sửa ánh xạ và backfill lại tới khi chỉ còn lệch trong cửa sổ lag. Chuyển đọc dần qua cờ theo route, chia theo id, xử lý read-your-writes. Chuyển ghi bằng cách chặn ghi vài giây, chờ lag 0, setval, đổi cờ, bật CDC ngược. Mỗi pha có tiêu chí qua cửa và ngưỡng rollback viết sẵn; giữ đường ngược qua một chu kỳ nghiệp vụ rồi mới tắt MySQL, sau khi thử khôi phục backup cuối.',
    points: [
      'Ánh xạ kiểu cụ thể (timezone, decimal, collation, zero-date) và kiểm dữ liệu nguồn',
      'CDC bắt đầu trước backfill; backfill theo PK có throttle; đo lag',
      'Shadow read + đối chiếu băm theo khúc làm bằng chứng trước khi chuyển',
      'Chuyển đọc dần bằng cờ, rồi chuyển ghi với vài giây ngắt và setval',
      'Đường lui bằng CDC ngược, tiêu chí rollback viết sẵn, tắt hệ cũ sau một chu kỳ',
    ],
  },
];
