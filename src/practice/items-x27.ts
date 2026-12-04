import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x27). */
export const ITEMS_X27: PracticeItem[] = [
  /* ================= cohort-retention ================= */
  {
    id: 'data.cohort-count-events',
    phase: 'data',
    lesson: 'cohort-retention',
    kind: 'debug',
    prompt:
      'Dashboard retention báo cohort tuần 02/11 có 3.000 user nhưng W1 = 134%. Câu SQL JOIN cohort với events rồi GROUP BY cohort_week, week_n. Nguyên nhân gần như chắc chắn là gì?',
    code: `SELECT c.cohort_week, week_n, COUNT(*) AS active
FROM cohort c JOIN events e ON e.user_id = c.user_id
GROUP BY 1, 2;`,
    options: [
      {
        text: 'Đang đếm hàng sau JOIN (mỗi event một hàng), phải dùng COUNT(DISTINCT e.user_id)',
        correct: true,
        why: 'JOIN một-nhiều tạo một hàng cho mỗi event. User mở app 5 lần trong tuần được tính 5. Đếm người thì dùng COUNT(DISTINCT user_id).',
      },
      {
        text: 'Cohort size bị đếm thiếu do date_trunc làm tròn sai',
        why: 'Size sai cũng làm lệch, nhưng câu này đang đếm COUNT(*) sau JOIN: lỗi nằm ở tử số, và đây là nguyên nhân phổ biến nhất của > 100%.',
      },
      {
        text: 'Thiếu ORDER BY nên GROUP BY gộp nhầm nhóm',
        why: 'ORDER BY chỉ sắp xếp đầu ra, không ảnh hưởng cách chia nhóm hay đếm.',
      },
      {
        text: 'Postgres đếm cả hàng NULL trong COUNT(*), nên phải dùng COUNT(1)',
        why: 'COUNT(*) và COUNT(1) cho cùng kết quả. Vấn đề là đơn vị đếm (event thay vì user), không phải NULL.',
      },
    ],
  },
  {
    id: 'data.cohort-timezone-shift',
    phase: 'data',
    lesson: 'cohort-retention',
    kind: 'predict',
    prompt:
      'Cột users.created_at là timestamptz. User đăng ký lúc 06:30 sáng thứ Hai 02/11 giờ VN. Job báo cáo chạy trong container có TimeZone = UTC và dùng date_trunc(\'week\', created_at). User này vào cohort nào?',
    options: [
      {
        text: 'Tuần 02/11, vì timestamptz đã lưu kèm múi giờ',
        why: 'timestamptz lưu một thời điểm tuyệt đối, không nhớ múi giờ lúc ghi. date_trunc cắt theo TimeZone của phiên đang chạy.',
      },
      {
        text: 'Tuần 26/10, vì 06:30 giờ VN là 23:30 Chủ nhật 01/11 theo UTC',
        correct: true,
        why: 'Phiên UTC thấy thời điểm đó là Chủ nhật, nên date_trunc về thứ Hai 26/10. Sửa: date_trunc(\'week\', created_at AT TIME ZONE \'Asia/Ho_Chi_Minh\').',
      },
      {
        text: 'Postgres báo lỗi vì date_trunc trên timestamptz cần tham số múi giờ',
        why: 'date_trunc(text, timestamptz) chạy bình thường, dùng TimeZone của phiên. Tham số múi giờ thứ ba chỉ là tuỳ chọn (Postgres 12+).',
      },
    ],
  },
  {
    id: 'data.cohort-traps-multi',
    phase: 'data',
    lesson: 'cohort-retention',
    kind: 'multi',
    prompt:
      'Báo cáo chạy thứ Hai 07/12. Chọn TẤT CẢ cách làm đúng khi tính bảng retention W1/W2/W4 theo cohort tuần đăng ký.',
    options: [
      {
        text: 'Ô của tuần chưa trôi qua hết (vd W4 của cohort 23/11) để NULL, không ghi 0%',
        correct: true,
        why: 'Tuần chưa xảy ra thì chưa có dữ liệu. Ghi 0% làm các cohort mới trông như rơi tự do.',
      },
      {
        text: 'W1 trung bình của tháng = SUM(user quay lại) / SUM(size) trên các cohort đã đủ tuổi',
        correct: true,
        why: 'Có trọng số theo cỡ cohort. Trung bình các phần trăm cho cohort nhỏ nặng ngang cohort lớn.',
      },
      {
        text: 'Gán cohort theo giờ VN nhưng tính tuần của event theo UTC cho nhanh',
        why: 'week_n là hiệu hai mốc tuần: hai mốc phải cùng múi giờ, không thì event sát nửa đêm thứ Hai bị lệch tuần.',
      },
      {
        text: 'Đếm COUNT(DISTINCT user_id) theo (cohort_week, week_n)',
        correct: true,
        why: 'Một người mở app nhiều lần vẫn chỉ là một người quay lại.',
      },
      {
        text: 'Lọc bỏ cohort có ít user để bảng gọn, không cần ghi cỡ cohort',
        why: 'Nên giữ và ghi kèm cỡ cohort để người đọc tự cân độ nhiễu; ẩn cỡ cohort làm 50% của 2 user trông ngang 50% của 10.000 user.',
      },
    ],
  },
  {
    id: 'data.funnel-order-steps',
    phase: 'data',
    lesson: 'cohort-retention',
    kind: 'order',
    prompt:
      'Viết câu SQL funnel "đăng ký tháng 11 → kích hoạt trong 7 ngày → trả tiền sau kích hoạt". Xếp các bước xây câu truy vấn theo thứ tự phụ thuộc.',
    steps: [
      'Chốt định nghĩa từng bước với team sản phẩm (event nào, cửa sổ bao lâu)',
      'CTE s: user có created_at trong [02/11 00:00+07, 30/11 00:00+07)',
      'CTE a: JOIN s với events create_project trong 7 ngày, MIN(ts) GROUP BY user_id',
      'CTE p: JOIN a với events payment_succeeded có ts ≥ activated_at, MIN(ts) GROUP BY user_id',
      'SELECT COUNT(*) từ s, a, p và kiểm s ≥ a ≥ p',
    ],
    explain:
      'Định nghĩa đến trước SQL. Mỗi bước phụ thuộc bước trước: a cần signup_at của s để tính cửa sổ, p cần activated_at của a để đảm bảo thứ tự. Chỉ đếm khi mỗi CTE đã gom về một hàng mỗi user, và kiểm funnel không tăng để phát hiện JOIN nhân dòng.',
  },
  {
    id: 'data.funnel-join-rows-estimate',
    phase: 'data',
    lesson: 'cohort-retention',
    kind: 'estimate',
    prompt:
      'Một câu funnel lỗi viết SELECT COUNT(*) FROM s JOIN events cp ON … (create_project) JOIN events pay ON … (payment). Tháng này có 2.000 user đã trả tiền; trung bình mỗi người có 3 event create_project và 2 event payment_succeeded (gia hạn + mua seat). Bước "trả tiền" sẽ báo khoảng bao nhiêu?',
    answer: 12_000,
    unit: 'hàng',
    tolerance: 1.5,
    solution:
      'Hai JOIN một-nhiều nhân nhau: mỗi user trả tiền tạo 3 × 2 = 6 hàng. 2.000 × 6 = 12.000, gấp 6 lần số người thật. Sửa: gom mỗi bước về một hàng mỗi user (MIN(ts) … GROUP BY user_id) trước khi JOIN bước sau, hoặc COUNT(DISTINCT user_id).',
  },
  {
    id: 'data.funnel-review-sql',
    phase: 'data',
    lesson: 'cohort-retention',
    kind: 'review',
    prompt:
      'Review câu funnel tháng 11 (PostgreSQL, job chạy trong container TimeZone = UTC). Định nghĩa: kích hoạt = create_project trong 7 ngày sau đăng ký; trả tiền = payment sau kích hoạt. Đánh dấu các dòng sai.',
    lines: [
      'WITH s AS (',
      '  SELECT id AS user_id, created_at AS signup_at FROM users',
      "  WHERE created_at >= '2026-11-01' AND created_at < '2026-12-01'",
      '),',
      'a AS (',
      '  SELECT s.user_id, MIN(e.ts) AS activated_at',
      '  FROM s JOIN events e ON e.user_id = s.user_id',
      "   AND e.name = 'create_project' AND e.ts >= s.signup_at",
      '  GROUP BY s.user_id',
      '),',
      'p AS (',
      '  SELECT a.user_id FROM a JOIN events e ON e.user_id = a.user_id',
      "   AND e.name = 'payment_succeeded'",
      ')',
      'SELECT (SELECT COUNT(*) FROM s), (SELECT COUNT(*) FROM a), (SELECT COUNT(*) FROM p);',
    ],
    bugs: [
      {
        line: 3,
        why: "Mốc không có múi giờ trong phiên UTC nghĩa là 07:00 giờ VN: user đăng ký 00:00–07:00 ngày 01/11 bị loại, user 00:00–07:00 ngày 01/12 lại lọt vào. Viết '2026-11-01 00:00+07'.",
      },
      {
        line: 8,
        why: "Thiếu cửa sổ 7 ngày: cần AND e.ts < s.signup_at + INTERVAL '7 days'. Không có nó, cohort cũ luôn kích hoạt cao hơn chỉ vì có nhiều thời gian hơn.",
      },
      {
        line: 13,
        why: 'Thiếu điều kiện thứ tự e.ts >= a.activated_at, và p không GROUP BY nên mỗi event thanh toán là một hàng: COUNT(*) FROM p đếm event, không đếm người.',
      },
    ],
    explain:
      "Mốc kỳ phải kèm +07; a cần cửa sổ e.ts < signup_at + INTERVAL '7 days'; p cần e.ts >= a.activated_at và gom về MIN(e.ts) … GROUP BY a.user_id. Sau đó kiểm s ≥ a ≥ p.",
  },
  {
    id: 'data.cohort-where-to-run',
    phase: 'data',
    lesson: 'cohort-retention',
    kind: 'tradeoff',
    prompt:
      'Câu retention cohort quét bảng events 120 triệu hàng, mất 40 giây, chạy trên Postgres chính mỗi khi ai đó mở dashboard Metabase (khoảng 200 lần/ngày). Giờ cao điểm API chậm theo. Phương án hợp lý nhất cho team 4 backend, chưa có data team?',
    options: [
      {
        text: 'Bảng tóm tắt user_week_active(user_id, week) cập nhật mỗi đêm, dashboard đọc từ đó (hoặc từ read replica)',
        correct: true,
        why: 'Gom 120 triệu event còn vài trăm nghìn hàng; retention theo tuần không cần dữ liệu từng giây. Rẻ, dễ làm, tách tải khỏi DB chính.',
      },
      {
        text: 'Thêm index trên mọi cột của events',
        why: 'Câu này đọc gần như cả bảng nên index ít giúp; thêm nhiều index còn làm chậm mọi lần ghi event.',
      },
      {
        text: 'Dựng ngay cụm Spark + data lake để chạy báo cáo',
        why: 'Quá nặng cho quy mô 120 triệu hàng và team 4 người; chi phí vận hành lớn hơn vấn đề cần giải.',
      },
      {
        text: 'Tăng statement_timeout để câu không bị huỷ',
        why: 'Không giảm tải; chỉ làm câu chạy lâu hơn và giữ tài nguyên của DB chính lâu hơn.',
      },
    ],
  },

  /* ================= binary-search ================= */
  {
    id: 'dev-tools.bsearch-bisect-steps',
    phase: 'dev-tools',
    lesson: 'binary-search',
    kind: 'estimate',
    prompt:
      'Test đỏ trên main; tag release cách đó 1.000 commit còn xanh. Mỗi lần thử (checkout, build, chạy test) mất khoảng 3 phút. Dùng git bisect, mất khoảng bao nhiêu phút để tìm ra commit thủ phạm?',
    answer: 30,
    unit: 'phút',
    tolerance: 1.5,
    solution:
      'Có 1.000 commit có thể là thủ phạm. Mỗi lần thử bỏ đi một nửa: ⌈log₂ 1.000⌉ = 10 lần. 10 × 3 phút = 30 phút. Thử lần lượt từng commit có thể tới 1.000 × 3 = 3.000 phút (hơn hai ngày làm việc).',
  },
  {
    id: 'dev-tools.bsearch-equal-vs-lower',
    phase: 'dev-tools',
    lesson: 'binary-search',
    kind: 'debug',
    prompt:
      'Hàm tìm dòng log đầu tiên từ 14:03:00 trong file đã sắp theo thời gian. Mỗi giây có khoảng 16 dòng. Kết quả thường bắt đầu muộn hơn vài dòng, và có lúc trả −1 dù sau 14:03 còn rất nhiều log. Nguyên nhân?',
    code: `while lo <= hi {
    mid := (lo + hi) / 2
    if secOf(mid) == target { return mid }
    if secOf(mid) < target { lo = mid + 1 } else { hi = mid - 1 }
}
return -1`,
    options: [
      {
        text: 'Overflow ở (lo + hi) / 2',
        why: 'Với vài triệu dòng, lo + hi không vượt int64 (hay cả int32). Overflow không giải thích được việc trả dòng muộn hơn.',
      },
      {
        text: 'Đây là tìm "bằng": trả về một dòng bất kỳ của giây đó và −1 khi giây đó không có log; cần lower_bound (đầu tiên ≥ mốc)',
        correct: true,
        why: 'Dừng ngay khi gặp giá trị bằng nên không tìm tiếp sang trái. Lower_bound: ok(i) = ts[i] ≥ mốc, hi = mid khi đúng, lo = mid + 1 khi sai, trả về lo.',
      },
      {
        text: 'File chưa thực sự sắp xếp nên phải sort lại trước khi tìm',
        why: 'Log ghi thêm vào cuối nên đã tăng dần; lỗi xuất hiện cả với dữ liệu sắp hoàn hảo.',
      },
      {
        text: 'Vòng lặp phải dùng lo < hi thay cho lo <= hi',
        why: 'Chỉ đổi điều kiện dừng mà vẫn so bằng thì vẫn trả về dòng bất kỳ của giây đó.',
      },
    ],
  },
  {
    id: 'dev-tools.bsearch-review-lower-bound',
    phase: 'dev-tools',
    lesson: 'binary-search',
    kind: 'review',
    prompt:
      'Review hàm lower_bound viết tay (TypeScript) dùng để tìm byte offset trong file log 3 GB và vị trí trong mảng. Hợp đồng: trả về i nhỏ nhất trong [lo, hi) mà ok(i) đúng, không có thì trả về hi. Đánh dấu các dòng lỗi.',
    lines: [
      'export function firstTrue(lo: number, hi: number, ok: (i: number) => boolean): number {',
      '  while (lo < hi) {',
      '    const mid = (lo + hi) >> 1;',
      '    if (ok(mid)) {',
      '      hi = mid - 1;',
      '    } else {',
      '      lo = mid + 1;',
      '    }',
      '  }',
      '  return lo;',
      '}',
    ],
    bugs: [
      {
        line: 3,
        why: 'Toán tử >> ép về int32: với offset vượt 2³¹ (file > 2 GB) kết quả thành số âm hoặc sai. Dùng lo + Math.floor((hi - lo) / 2).',
      },
      {
        line: 5,
        why: 'Khi ok(mid) đúng, chính mid có thể là đáp án: phải hi = mid. hi = mid - 1 loại mất đáp án và trả về vị trí trước nó.',
      },
    ],
    explain:
      'Khuôn chuẩn: mid = lo + Math.floor((hi - lo) / 2); đúng thì hi = mid; sai thì lo = mid + 1; trả về lo. Viết test với ca: mảng rỗng, đáp án ở đầu, ở cuối, không có, nhiều phần tử trùng.',
  },
  {
    id: 'dev-tools.bsearch-when-applies',
    phase: 'dev-tools',
    lesson: 'binary-search',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ bài toán giải đúng được bằng tìm kiếm nhị phân (chia đôi theo một câu hỏi đúng/sai).',
    options: [
      {
        text: 'Batch size lớn nhất mà job vẫn không vượt 2 GB RAM (bộ nhớ dùng tăng theo batch size)',
        correct: true,
        why: '"Vượt RAM" đơn điệu theo batch size: tìm chỗ chuyển rồi lùi một bước.',
      },
      {
        text: 'Commit đầu tiên làm test hỏng, với test ổn định và lịch sử build được',
        correct: true,
        why: 'Trước thủ phạm xanh, từ thủ phạm đỏ: đúng dạng sai…sai đúng…đúng, chính là git bisect.',
      },
      {
        text: 'Tìm một request_id cụ thể trong file log sắp theo thời gian',
        why: 'File sắp theo thời gian, không theo request_id. Câu hỏi "id ≥ x" không đơn điệu theo vị trí, phải quét hoặc có index theo id.',
      },
      {
        text: 'Commit làm test hỏng khi test flaky đỏ ngẫu nhiên 20% số lần',
        why: 'Kết quả không đơn điệu; một lần "xanh nhầm" đẩy cả cuộc tìm sang sai nửa. Phải sửa flaky hoặc chạy lặp nhiều lần mỗi commit.',
      },
      {
        text: 'Số worker nhỏ nhất xử lý hết hàng đợi trong 1 giờ, khi throughput không giảm lúc thêm worker',
        correct: true,
        why: 'Tìm kiếm trên đáp án: "kịp" đơn điệu theo số worker.',
      },
    ],
  },
  {
    id: 'dev-tools.bsearch-not-found',
    phase: 'dev-tools',
    lesson: 'binary-search',
    kind: 'predict',
    prompt:
      'Go: i := sort.Search(len(lines), func(k int) bool { return !lines[k].At.Before(from) }), rồi đọc ngay lines[i].Msg. File log hôm nay kết thúc lúc 23:58, còn from là 00:00 ngày mai. Chuyện gì xảy ra?',
    options: [
      {
        text: 'i = -1 và code đọc lines[-1]',
        why: 'sort.Search không trả về -1; khi không có phần tử thoả, nó trả về n.',
      },
      {
        text: 'i = len(lines), đọc lines[i] gây panic: index out of range',
        correct: true,
        why: 'Hợp đồng lower_bound: không có thì trả về hi = n. Phải kiểm if i == len(lines) trước khi đọc.',
      },
      {
        text: 'i trỏ vào dòng cuối cùng (23:58), gần nhất với mốc',
        why: 'Hàm tìm vị trí đầu tiên ≥ mốc, không tìm "gần nhất". Dòng 23:58 không thoả nên không được trả về.',
      },
    ],
  },
  {
    id: 'dev-tools.bsearch-bisect-order',
    phase: 'dev-tools',
    lesson: 'binary-search',
    kind: 'order',
    prompt: 'Xếp các bước dùng git bisect để tìm và xác nhận commit làm TestCheckoutTotal hỏng.',
    steps: [
      'git bisect start',
      'git bisect bad HEAD và git bisect good v2.3.0',
      'git bisect run sh -c "go build ./... || exit 125; go test ./checkout -run TestCheckoutTotal -count=1"',
      'Đọc dòng "<hash> is the first bad commit"',
      'Xác nhận: <hash>^ xanh, <hash> đỏ',
      'git bisect reset',
    ],
    explain:
      'Phải bắt đầu phiên bisect và chốt hai mốc good/bad trước khi git có khoảng để chia đôi. bisect run lặp chia đôi tự động tới khi tìm ra first bad commit. Xác nhận trong lúc vẫn còn ở phiên bisect (hoặc ngay sau) rồi reset để quay về nhánh ban đầu.',
  },
];
