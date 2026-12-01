import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x15). */
export const ITEMS_X15: PracticeItem[] = [
  /* ================= table-partitioning ================= */
  {
    id: 'data-advanced.partition-user-query-slow',
    phase: 'data-advanced',
    lesson: 'table-partitioning',
    kind: 'debug',
    prompt:
      'Sau khi chuyển bảng events (2 tỉ dòng) sang partition theo NGÀY để dọn dữ liệu dễ hơn, endpoint "lịch sử của user" chậm từ 0,4 ms lên 60 ms và CPU database tăng gấp đôi. Mỗi partition đều có index (user_id, created_at). Nguyên nhân chính?',
    code: `SELECT * FROM events WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50;

-- EXPLAIN (rút gọn)
Limit
  ->  Merge Append
        ->  Index Scan Backward using events_2026_11_30_user_id_created_at_idx ...
        ... 729 nhánh nữa ...
Planning Time: 41.7 ms
Execution Time: 18.3 ms`,
    options: [
      {
        text: 'Index trên từng partition bị hỏng, cần REINDEX',
        why: 'Plan vẫn dùng đúng index ở mọi nhánh. Vấn đề là số nhánh, không phải chất lượng index.',
      },
      {
        text: 'Truy vấn không có điều kiện trên created_at nên không pruning được: planner phải lên kế hoạch, khoá và mở 730 partition, mỗi nhánh một lần đi xuống B-tree',
        correct: true,
        why: 'Planning 41 ms là dấu hiệu rõ: chi phí tăng theo số partition. Cách sửa: giới hạn lịch sử theo thời gian (thêm created_at >= …) để pruning hoạt động, giảm số partition (theo tháng), hoặc giữ bảng/tổng hợp riêng cho truy vấn theo user.',
      },
      {
        text: 'Cần tăng work_mem để Merge Append sắp xếp trong RAM',
        why: 'Merge Append không sắp xếp lại; nó trộn các luồng đã có thứ tự từ index. Thời gian nằm ở planning và số nhánh, work_mem không giúp.',
      },
      {
        text: 'Partition làm mất thống kê nên planner chọn sai plan',
        why: 'Mỗi partition có thống kê riêng và plan đã chọn index scan hợp lý ở mọi nhánh. Chọn plan không sai; nó chỉ phải lặp lại 730 lần.',
      },
    ],
  },
  {
    id: 'data-advanced.partition-pk-tradeoff',
    phase: 'data-advanced',
    lesson: 'table-partitioning',
    kind: 'tradeoff',
    prompt:
      'Bảng payments 400 GB cần giữ 7 năm theo luật, nhưng chỉ 3 tháng gần nhất được truy vấn thường xuyên. Có ràng buộc UNIQUE (external_ref) để chống ghi trùng giao dịch từ cổng thanh toán, và truy vấn hay gặp là tra theo external_ref. Phương án nào hợp lý nhất?',
    options: [
      {
        text: 'Partition theo created_at, giữ UNIQUE (external_ref) như cũ',
        why: 'PostgreSQL từ chối: UNIQUE trên bảng partition phải chứa khoá partition. Đổi thành UNIQUE (external_ref, created_at) thì không còn chống trùng được, vì cùng external_ref với hai thời điểm khác nhau là hợp lệ.',
      },
      {
        text: 'Partition theo tháng, PK (id, created_at), chuyển chống trùng sang một bảng nhỏ payment_refs(external_ref PRIMARY KEY) ghi trong cùng giao dịch; đưa partition cũ ra kho lưu trữ khi hết thời gian truy vấn thường xuyên',
        correct: true,
        why: 'Giữ được bất biến chống trùng bằng một index toàn cục nhỏ (chỉ một cột), đồng thời có vòng đời theo tháng: partition cũ DETACH rồi xuất ra lưu trữ rẻ. Tra theo external_ref đi qua bảng refs (có created_at) rồi pruning về đúng partition.',
      },
      {
        text: 'Partition HASH theo external_ref để truy vấn tra cứu nhanh',
        why: 'Giữ được UNIQUE nhưng mất vòng đời theo thời gian: dữ liệu 7 năm trộn đều mọi partition, không DROP được tháng cũ, và mọi partition đều nóng.',
      },
      {
        text: 'Không partition, chỉ dùng DELETE theo lô hằng đêm cho dữ liệu quá 7 năm',
        why: 'Phải giữ 7 năm nên DELETE ít, nhưng vẫn để lại bảng 400 GB+ với index khổng lồ, VACUUM toàn bảng hàng giờ và không tách được phần nóng/nguội.',
      },
    ],
  },
  {
    id: 'data-advanced.partition-pruning-multi',
    phase: 'data-advanced',
    lesson: 'table-partitioning',
    kind: 'multi',
    prompt:
      'Bảng events PARTITION BY RANGE (created_at timestamptz), mỗi tháng một partition. Chọn TẤT CẢ truy vấn mà PostgreSQL có thể bỏ bớt partition (lúc lập kế hoạch hoặc lúc bắt đầu thực thi).',
    options: [
      {
        text: "WHERE created_at >= '2026-11-01' AND created_at < '2026-12-01'",
        correct: true,
        why: 'So trực tiếp cột khoá với hằng số: pruning lúc lập kế hoạch, chỉ còn một partition.',
      },
      {
        text: "WHERE created_at >= now() - interval '7 days'",
        correct: true,
        why: 'now() là hàm STABLE nên pruning xảy ra lúc bắt đầu thực thi; EXPLAIN in "Subplans Removed". Thiếu cận trên nên các partition tương lai (nếu có) vẫn bị giữ lại.',
      },
      {
        text: "WHERE created_at::date = '2026-11-15'",
        why: 'Điều kiện đặt trên biểu thức của cột, không phải chính cột khoá, nên không pruning được. Viết lại thành khoảng [2026-11-15, 2026-11-16).',
      },
      {
        text: 'WHERE created_at >= $1 với prepared statement dùng generic plan',
        correct: true,
        why: 'Generic plan không biết giá trị lúc lập kế hoạch, nhưng runtime pruning loại partition khi executor khởi động với giá trị thật.',
      },
      {
        text: "WHERE date_trunc('month', created_at) = '2026-11-01'",
        why: 'Hàm bọc cột khoá: planner không suy ra được khoảng giá trị, phải quét mọi partition.',
      },
      {
        text: 'WHERE user_id = 42',
        why: 'Không có điều kiện trên khoá partition, mọi partition đều có thể chứa dòng của user 42.',
      },
    ],
  },
  {
    id: 'data-advanced.partition-delete-wal-estimate',
    phase: 'data-advanced',
    lesson: 'table-partitioning',
    kind: 'estimate',
    prompt:
      'Job dọn dữ liệu chạy DELETE FROM events WHERE created_at < … xoá 80 triệu dòng của một tháng. Tháng đó chiếm 10,4 GB heap (trang 8 KB). Giả sử mỗi trang bị sửa lần đầu sau checkpoint phải ghi full-page image 8 KB, và mỗi dòng xoá sinh thêm một bản ghi WAL ~54 byte. Lệnh này sinh khoảng bao nhiêu GB WAL? (Bỏ qua WAL của VACUUM sau đó.)',
    answer: 14.7,
    unit: 'GB',
    tolerance: 1.5,
    solution:
      'Full-page images: mọi trang của tháng đó đều bị sửa ít nhất một lần, 10,4 GB / 8 KB ≈ 1,27 triệu trang × 8 KB ≈ 10,4 GB. Bản ghi xoá: 80 triệu × 54 byte ≈ 4,3 GB. Tổng ≈ 14,7 GB, nhiều hơn chính lượng dữ liệu bị xoá. Toàn bộ phải gửi sang replica và lưu vào WAL archive. Cùng việc đó bằng DETACH PARTITION … CONCURRENTLY + DROP TABLE chỉ sinh vài KB WAL.',
  },
  {
    id: 'data-advanced.partman-job-review',
    phase: 'data-advanced',
    lesson: 'table-partitioning',
    kind: 'review',
    prompt:
      'Job dọn partition chạy mỗi đêm trên bảng events (partition theo tháng, có thêm partition DEFAULT để "phòng khi quên"). Đánh dấu các dòng sẽ gây sự cố.',
    lines: [
      'BEGIN;',
      "CREATE TABLE IF NOT EXISTS events_2026_12 PARTITION OF events",
      "  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');",
      'ALTER TABLE events DETACH PARTITION events_2025_11 CONCURRENTLY;',
      'DROP TABLE events_2025_11;',
      "DELETE FROM events_default WHERE created_at < now() - interval '12 months';",
      'COMMIT;',
      '',
      '-- cron: 0 23 30 * *   (chạy ngày 30 hằng tháng)',
    ],
    bugs: [
      {
        line: 1,
        why: 'Bọc mọi thứ trong một transaction: DETACH … CONCURRENTLY không được chạy trong transaction block nên cả job lỗi ngay, và không partition nào được tạo hay xoá.',
      },
      {
        line: 4,
        why: 'Bảng có partition DEFAULT: DETACH CONCURRENTLY không được phép khi tồn tại partition DEFAULT. Phải bỏ DEFAULT hoặc dùng DETACH thường (khoá ACCESS EXCLUSIVE bảng cha, chạy lúc vắng).',
      },
      {
        line: 9,
        why: 'Tháng 2 không có ngày 30 nên job không chạy trong tháng 2: partition tháng 3 không được tạo và INSERT lỗi lúc sang tháng 3. Chỉ tạo partition cho tháng kế tiếp vào ngày áp chót cũng quá sát: chạy mỗi ngày và tạo trước vài tháng.',
      },
    ],
    explain:
      'Tách mỗi lệnh thành một giao dịch tự commit, chạy job hằng ngày, tạo trước 3–4 tháng (CREATE TABLE IF NOT EXISTS là idempotent), bỏ partition DEFAULT hoặc giám sát để nó luôn rỗng, và cảnh báo khi số partition có cận trên ở tương lai < 2.',
  },
  {
    id: 'data-advanced.partition-cutover-order',
    phase: 'data-advanced',
    lesson: 'table-partitioning',
    kind: 'order',
    prompt:
      'Đổi lịch dọn dữ liệu của bảng events đã partition theo tháng từ DELETE sang DETACH + DROP, cho tháng 2025-11, trong lúc app vẫn ghi đọc bình thường. Xếp các bước theo đúng thứ tự.',
    steps: [
      'Kiểm tra bảng không có partition DEFAULT và không có truy vấn báo cáo dài đang chạy',
      'ALTER TABLE events DETACH PARTITION events_2025_11 CONCURRENTLY (ngoài transaction)',
      'Xuất events_2025_11 ra kho lưu trữ nếu cần giữ (COPY TO / pg_dump -t)',
      'DROP TABLE events_2025_11',
      'Kiểm tra pg_stat_replication: replay_lag vẫn ≈ 0 và dung lượng đĩa đã giảm',
    ],
    explain:
      'DETACH CONCURRENTLY bị chặn bởi partition DEFAULT và phải đợi các truy vấn đang dùng bảng cha xong, nên kiểm tra trước. Sau khi tháo, partition là bảng độc lập: xuất dữ liệu ra lưu trữ rồi mới DROP (DROP không lùi lại được). Cuối cùng xác nhận thao tác không gây trễ replica và đĩa đã được trả lại.',
  },
  {
    id: 'data-advanced.partition-when-open',
    phase: 'data-advanced',
    lesson: 'table-partitioning',
    kind: 'open',
    prompt:
      'Team đề xuất partition mọi bảng lớn hơn 50 GB "cho nhanh". Bạn đánh giá đề xuất này thế nào, và khi nào partition thật sự đáng làm?',
    answer:
      'Partition không làm truy vấn có index tốt nhanh hơn đáng kể; B-tree trên 2 tỉ dòng vẫn chỉ 4 tầng. Lợi ích thật là vòng đời dữ liệu (DROP partition thay vì DELETE hàng chục triệu dòng sinh WAL, bloat, VACUUM lâu), bảo trì từng phần, index nóng nhỏ vừa RAM, và pruning khi gần như mọi truy vấn nóng có điều kiện trên khoá partition. Cái giá: truy vấn thiếu khoá phải quét mọi partition, UNIQUE/PK phải chứa khoá partition, phải có job tạo trước và giám sát partition tương lai, quá nhiều partition làm planning chậm. Vì vậy chỉ partition bảng lớn có trục thời gian/tenant rõ ràng, sau khi kiểm tra top truy vấn trong pg_stat_statements, và giữ số partition ở mức vài chục tới vài trăm. Nó cũng không thay sharding: mọi partition vẫn trên một máy.',
    points: [
      'Lợi ích chính là dọn dữ liệu bằng DROP và bảo trì từng phần, không phải tốc độ đọc',
      'Truy vấn thiếu khoá partition chậm hơn bảng đơn; kiểm tra pg_stat_statements trước',
      'PK/UNIQUE phải chứa khoá partition',
      'Cần job tạo trước + giám sát; tránh hàng nghìn partition',
      'Partition vẫn trên một máy, khác sharding',
    ],
  },

  /* ================= backup-pitr ================= */
  {
    id: 'data-advanced.pitr-replica-not-backup',
    phase: 'data-advanced',
    lesson: 'backup-pitr',
    kind: 'predict',
    prompt:
      'Cụm PostgreSQL có primary và một replica synchronous (synchronous_commit = on) ở AZ khác. 10:15 một migration lỗi chạy UPDATE users SET email = NULL trên toàn bảng. 10:20 bạn failover sang replica. Kết quả?',
    options: [
      {
        text: 'Replica có email đúng vì synchronous replication kiểm tra dữ liệu trước khi áp dụng',
        why: 'Synchronous chỉ bảo đảm replica đã nhận (và tuỳ cấu hình là đã áp dụng) WAL trước khi primary báo commit. Nó không đánh giá nội dung thay đổi.',
      },
      {
        text: 'Replica cũng có email = NULL: nó đã nhận và áp dụng UPDATE như mọi giao dịch hợp lệ; failover chỉ đổi máy, không đổi dữ liệu',
        correct: true,
        why: 'Replication sao chép mọi thay đổi đã commit, kể cả thay đổi sai. Cần base backup + WAL archive để khôi phục về 10:14, hoặc delayed replica nếu phát hiện kịp trong cửa sổ trễ.',
      },
      {
        text: 'Replica còn dữ liệu của 10:14 vì replica luôn trễ vài phút',
        why: 'Replica streaming thường trễ vài ms, synchronous còn ít hơn. Trễ có chủ đích chỉ có ở delayed replica (recovery_min_apply_delay).',
      },
    ],
  },
  {
    id: 'data-advanced.pitr-recovery-stuck',
    phase: 'data-advanced',
    lesson: 'backup-pitr',
    kind: 'debug',
    prompt:
      'Diễn tập PITR: khôi phục base backup 02:00 với recovery_target_time = 14:30. Máy khôi phục dừng sớm và báo lỗi như dưới. Nguyên nhân khả dĩ nhất?',
    code: `LOG:  restored log file "000000010000005A000000F2" from archive
LOG:  restored log file "000000010000005A000000F3" from archive
cp: cannot stat '/mnt/wal/000000010000005A000000F4': No such file or directory
LOG:  redo done at 5A/F3FFFFA0 system usage: ...
LOG:  last completed transaction was at log time 2026-11-29 09:12:44+07
FATAL:  recovery ended before configured recovery target was reached

# trên primary:  archive_command = 'cp %p /mnt/wal/%f || true'`,
    options: [
      {
        text: 'recovery_target_time ghi sai múi giờ',
        why: 'Múi giờ sai chỉ dời mục tiêu vài giờ. Ở đây recovery dừng vì không tìm thấy segment F4, sớm hơn mục tiêu rất xa.',
      },
      {
        text: 'Base backup 02:00 bị hỏng nên phải dùng bản cũ hơn',
        why: 'Base backup đã khôi phục và replay chạy được tới 09:12; lỗi nằm ở chuỗi WAL bị đứt sau đó.',
      },
      {
        text: 'Chuỗi WAL bị thủng: archive_command có "|| true" nên khi cp lỗi (vd đĩa /mnt/wal đầy lúc 09:12) vẫn trả về 0, PostgreSQL tưởng đã archive và tái sử dụng segment',
        correct: true,
        why: 'archive_command phải trả mã khác 0 khi thất bại để PostgreSQL giữ WAL và thử lại. "|| true" che lỗi, mọi thứ sau lỗ thủng không khôi phục được. Đây chính là thứ diễn tập restore bắt được trước khi gặp sự cố thật.',
      },
      {
        text: 'restore_command chạy quá chậm nên PostgreSQL hết thời gian chờ',
        why: 'Recovery không có timeout kiểu đó; nó chờ restore_command trả kết quả. Thông báo "cannot stat" cho biết file không tồn tại.',
      },
    ],
  },
  {
    id: 'data-advanced.pitr-strategy-multi',
    phase: 'data-advanced',
    lesson: 'backup-pitr',
    kind: 'multi',
    prompt:
      'Chọn TẤT CẢ phát biểu ĐÚNG về backup PostgreSQL trong production.',
    options: [
      {
        text: 'pg_dump cho một ảnh chụp nhất quán tại thời điểm bắt đầu dump, dù dump chạy nhiều giờ',
        correct: true,
        why: 'pg_dump đọc trong một snapshot REPEATABLE READ duy nhất (song song -j thì dùng snapshot chung).',
      },
      {
        text: 'Có thể phát lại WAL archive lên một bản pg_dump để khôi phục tới 14:03',
        why: 'WAL là thay đổi vật lý theo trang, chỉ áp dụng được lên đúng bản sao vật lý (base backup) mà nó xuất phát. pg_dump là bản logical, không có PITR.',
      },
      {
        text: 'archive_timeout = 60s giới hạn RPO khi mất primary ở khoảng 1 phút, kể cả khi DB ít ghi',
        correct: true,
        why: 'Không có nó, một segment 16 MB có thể nằm hàng giờ chưa đầy và chưa được archive.',
      },
      {
        text: 'Khôi phục dừng theo recovery_target_xid với recovery_target_inclusive = off sẽ dừng ngay trước commit của giao dịch đó',
        correct: true,
        why: 'Đây là cách chính xác nhất để loại đúng một giao dịch sai mà giữ mọi giao dịch commit trước nó.',
      },
      {
        text: 'Khi đã có WAL archive thì chỉ cần một base backup duy nhất từ lúc dựng hệ thống',
        why: 'Về lý thuyết được, nhưng RTO = phát lại toàn bộ WAL từ ngày đầu (hàng tháng WAL, nhiều ngày) và một segment hỏng là mất hết. Cần base backup định kỳ và giữ ít nhất 2 bản.',
      },
      {
        text: 'Máy khôi phục nên chạy với archive_mode = off',
        correct: true,
        why: 'Nếu không, nó có thể đẩy WAL của timeline mới vào cùng kho với production, gây lẫn lộn.',
      },
    ],
  },
  {
    id: 'data-advanced.pitr-rto-estimate',
    phase: 'data-advanced',
    lesson: 'backup-pitr',
    kind: 'estimate',
    prompt:
      'Sự cố lúc 20:00, base backup gần nhất chụp lúc 02:00. Base backup 600 GB tải từ S3 với tốc độ 400 MB/s. WAL sinh trung bình 12 GB/giờ, redo phát lại 30 MB/s. Cộng 20 phút dựng máy và kiểm tra. RTO ước tính bao nhiêu phút?',
    answer: 165,
    unit: 'phút',
    tolerance: 1.5,
    solution:
      'Tải base: 600 GB / 0,4 GB/s = 1.500 s ≈ 25 phút. WAL cần phát lại: 18 giờ × 12 GB = 216 GB; 216.000 MB / 30 MB/s = 7.200 s = 120 phút. Cộng 20 phút: ≈ 165 phút (~2 giờ 45). Phần lớn là redo đơn luồng, vì vậy muốn RTO ngắn hơn phải chụp base backup dày hơn (hoặc incremental) thay vì chỉ tăng băng thông tải.',
  },
  {
    id: 'data-advanced.pitr-config-review',
    phase: 'data-advanced',
    lesson: 'backup-pitr',
    kind: 'review',
    prompt:
      'Cấu hình backup của một DB 300 GB, mục tiêu RPO ≤ 5 phút khi mất primary và khôi phục được về bất kỳ thời điểm nào trong 7 ngày. Đánh dấu các dòng không đạt mục tiêu.',
    lines: [
      'wal_level = replica',
      'archive_mode = on',
      "archive_command = 'test ! -f /backup/wal/%f && cp %p /backup/wal/%f'",
      'archive_timeout = 0',
      '# /backup là thư mục NFS gắn từ cùng máy chủ lưu trữ với data directory',
      '',
      '# crontab',
      '0 2 * * 0  pg_basebackup -D /backup/base/$(date +\\%F) -Ft -z -X stream',
      '0 3 * * *  find /backup/base -mtime +3 -exec rm -rf {} +',
      '0 4 * * *  find /backup/wal -mtime +3 -delete',
    ],
    bugs: [
      {
        line: 4,
        why: 'archive_timeout = 0 tắt việc ép đóng segment: lúc ít ghi, một segment 16 MB có thể nằm hàng giờ chưa được archive, vượt RPO 5 phút. Đặt 60s–300s.',
      },
      {
        line: 5,
        why: 'Kho backup nằm trên cùng hệ thống lưu trữ với dữ liệu: hỏng storage (hoặc ransomware) là mất cả hai. Cần kho tách biệt, tốt nhất là object storage ở region/tài khoản khác.',
      },
      {
        line: 9,
        why: 'Base backup chỉ chụp Chủ nhật nhưng bị xoá sau 3 ngày: từ thứ Tư tới thứ Bảy không còn base backup nào, không khôi phục được gì.',
      },
      {
        line: 10,
        why: 'Xoá WAL sau 3 ngày trong khi base backup gần nhất có thể đã 6 ngày tuổi: chuỗi WAL từ base backup tới hiện tại bị cắt, không đạt "7 ngày". WAL phải được giữ tới khi base backup cũ nhất còn giữ hết hạn.',
      },
    ],
    explain:
      'Dòng 3 là cách viết đúng (không ghi đè, trả lỗi khi thất bại). Sửa: archive_timeout = 60s; kho tách biệt; base backup hằng ngày, giữ ≥ 8 ngày; để công cụ (pgBackRest/WAL-G/Barman) tự quản lý retention của base và WAL cùng nhau thay vì find -delete riêng lẻ; thêm diễn tập restore tự động.',
  },
  {
    id: 'data-advanced.pitr-incident-order',
    phase: 'data-advanced',
    lesson: 'backup-pitr',
    kind: 'order',
    prompt:
      'Phát hiện có người chạy DELETE FROM orders thiếu WHERE trên production 10 phút trước; primary vẫn chạy và đã có đơn mới. Bạn có base backup + WAL archive. Xếp các bước xử lý theo đúng thứ tự.',
    steps: [
      'Giữ nguyên primary, chạy pg_switch_wal() để segment chứa lệnh DELETE được archive',
      'Tìm xid/thời điểm commit của DELETE từ log và pg_waldump',
      'Restore base backup ra máy mới với recovery_target_xid, inclusive = off, action = pause',
      'Chờ log "recovery stopping before commit of transaction …", kiểm tra số dòng và bảng con',
      'Chép các dòng bị xoá về bảng tạm trên primary rồi INSERT … ON CONFLICT DO NOTHING',
    ],
    explain:
      'Không đụng primary để giữ đơn mới. Segment chứa commit của DELETE phải có trong kho thì recovery mới biết chỗ dừng. Biết chính xác xid trước khi restore để đặt mục tiêu. Kiểm tra khi máy còn ở trạng thái pause (chưa promote, còn đường lùi). Cuối cùng chép đúng phần bị mất về, không ghi đè dữ liệu mới.',
  },
  {
    id: 'data-advanced.pitr-backup-strategy-open',
    phase: 'data-advanced',
    lesson: 'backup-pitr',
    kind: 'open',
    prompt:
      'Bạn được giao thiết kế chiến lược backup cho database PostgreSQL 500 GB của một sàn thương mại điện tử. Trình bày chiến lược, RPO/RTO mục tiêu và cách bạn chứng minh nó hoạt động.',
    answer:
      'Hai lớp với hai mục đích: streaming replica (có Patroni) cho sự cố phần cứng, RTO ~30 giây; base backup hằng ngày + WAL archive liên tục lên object storage ở region/tài khoản khác (pgBackRest hoặc WAL-G) cho lỗi người và PITR, archive_timeout 60s nên RPO khi mất cả cụm ≤ 1 phút. Giữ ít nhất 2 bản full và WAL đủ 14 ngày, mã hoá, bật object lock. RTO PITR ước tính từ tốc độ tải base backup và tốc độ redo, ví dụ 1–2 giờ; muốn ngắn hơn thì chụp base dày hơn hoặc thêm delayed replica 1–4 giờ làm đường tắt. Chứng minh bằng diễn tập tự động hằng tuần: khôi phục về một thời điểm ngẫu nhiên, chạy pg_amcheck và đối chiếu nghiệp vụ, đo RTO thật. Giám sát tuổi của backup mới nhất, pg_stat_archiver (failed_count, last_archived_time) và cảnh báo theo dữ liệu (số dòng bảng quan trọng giảm đột ngột) để phát hiện lỗi người sớm.',
    points: [
      'Replica cho HA, không phải backup; cần base backup + WAL archive cho PITR',
      'RPO/RTO cụ thể và cách tính (archive_timeout, tải base + redo)',
      'Kho tách biệt, mã hoá, retention ≥ 2 bản full, quy tắc 3-2-1',
      'Diễn tập restore tự động, đo RTO thật',
      'Giám sát tuổi backup, pg_stat_archiver và cảnh báo theo dữ liệu',
    ],
  },
];
