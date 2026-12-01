/**
 * Ngân hàng bài luyện tập của lộ trình. Mỗi mục có đáp án thật, không phải tự chấm cảm tính.
 *
 * QUAN TRỌNG: kết quả của người học được lưu theo `id`. Không đổi/xoá `id` đã phát hành;
 * sửa nội dung thì giữ nguyên id, thêm câu mới thì đặt id mới.
 * id = `<key chặng>.<slug>` (chữ thường, số, gạch ngang), ví dụ `foundation.race-counter`.
 *
 * Mười ba dạng câu; schema dùng chung cho quiz cuối bài và phòng luyện riêng:
 *   predict / debug / tradeoff  trắc nghiệm một đáp án đúng
 *   multi                       chọn TẤT CẢ đáp án đúng (không biết trước có mấy cái đúng)
 *   order                       sắp xếp các bước/sự kiện theo đúng thứ tự
 *   estimate                    ước lượng một con số (back-of-the-envelope), chấm theo hệ số sai lệch
 *   review                      đọc code/cấu hình/log, đánh dấu những dòng có lỗi
 *   open                        câu phỏng vấn mở, tự đối chiếu với đáp án mẫu
 *   boolean / match / cloze     đánh giá nhận định, ghép bằng chứng, điền bản vá
 *   numeric / incident          tính nhiều đại lượng, chuỗi quyết định xử lý sự cố
 */

interface Base {
  id: string;
  /** Key chặng trong lessons/track.ts. */
  phase: string;
  /** Bài học để xem lại khi trả lời sai (id bài). */
  lesson?: string;
  prompt: string;
  /** Các bài trong phòng luyện riêng không làm thay đổi điều kiện hoàn thành bài học. */
  moduleOnly?: boolean;
  family?: string;
  origin?: 'case' | 'model';
  tags?: string[];
  context?: string;
  focus?: 'reasoning' | 'calculation';
  collection?: 'fieldwork';
}

/** Câu trắc nghiệm một đáp án đúng. Mọi lựa chọn đều có `why`: vì sao đúng, hoặc vì sao sai (ngộ nhận phổ biến). */
export interface ChoiceItem extends Base {
  /**
   * predict: cho một tình huống/thiết lập, hỏi điều gì sẽ xảy ra.
   * debug:   cho triệu chứng/log/số liệu, hỏi nguyên nhân hoặc cách sửa đúng.
   * tradeoff: chọn phương án phù hợp nhất cho một yêu cầu cụ thể.
   */
  kind: 'predict' | 'debug' | 'tradeoff';
  /** Đoạn code/log/cấu hình minh hoạ (hiện bằng font mono). */
  code?: string;
  /** 3–4 lựa chọn, đúng một cái có `correct: true`. */
  options: { text: string; correct?: true; why: string }[];
}

/**
 * Chọn tất cả đáp án đúng. 4–6 lựa chọn, ít nhất 2 đúng và ít nhất 1 sai.
 * Chấm: (số đúng chọn được − số sai chọn nhầm) / tổng số đúng; đúng hoàn toàn khi chọn khớp tuyệt đối.
 */
export interface MultiItem extends Base {
  kind: 'multi';
  code?: string;
  options: { text: string; correct?: true; why: string }[];
}

/**
 * Sắp xếp theo đúng thứ tự. `steps` viết theo THỨ TỰ ĐÚNG (giao diện tự xáo), 4–7 bước.
 * Chấm theo dãy con tăng dài nhất: đặt lệch một bước vẫn được điểm phần lớn.
 */
export interface OrderItem extends Base {
  kind: 'order';
  code?: string;
  steps: string[];
  /** Giải thích vì sao thứ tự là như vậy (hiện sau khi nộp). */
  explain: string;
}

/**
 * Ước lượng một con số dương. Đúng nếu trong khoảng [answer / tolerance, answer × tolerance],
 * đúng một phần nếu trong [answer / tolerance², answer × tolerance²].
 */
export interface EstimateItem extends Base {
  kind: 'estimate';
  code?: string;
  answer: number;
  /** Đơn vị hiển thị cạnh ô nhập, vd "QPS", "GB", "ms", "máy". */
  unit: string;
  /** Hệ số sai lệch chấp nhận, mặc định 2 (gấp đôi hoặc một nửa vẫn tính đúng). */
  tolerance?: number;
  /** Lời giải từng bước, có các giả định và phép tính (hiện sau khi nộp). */
  solution: string;
}

/**
 * Review code: hiện từng dòng, người học bấm chọn các dòng có lỗi.
 * `bugs[].line` đánh số từ 1 theo `lines`. 6–20 dòng, 1–4 dòng lỗi.
 * Chấm như `multi`: (dòng lỗi tìm đúng − dòng đánh dấu nhầm) / tổng dòng lỗi.
 */
export interface ReviewItem extends Base {
  kind: 'review';
  lines: string[];
  bugs: { line: number; why: string }[];
  /** Tổng kết cách sửa (hiện sau khi nộp). */
  explain?: string;
}

/** Câu phỏng vấn mở: người học tự viết câu trả lời rồi so với đáp án mẫu và các ý chính. */
export interface OpenItem extends Base {
  kind: 'open';
  /** Đáp án mẫu ngắn gọn như khi trả lời phỏng vấn (3–6 câu). */
  answer: string;
  /** 3–5 ý chính người học phải nêu được; dùng để tự đối chiếu và tính điểm. */
  points: string[];
}

/** Đánh giá từng nhận định độc lập, không có gợi ý về số nhận định đúng. */
export interface BooleanItem extends Base {
  kind: 'boolean';
  statements: { text: string; correct: boolean; why: string }[];
}

/** Ghép từng bằng chứng với một nguyên nhân / ý nghĩa. Đích có thể chứa phương án nhiễu. */
export interface MatchItem extends Base {
  kind: 'match';
  targets: string[];
  pairs: { text: string; target: number; why: string }[];
}

/** Hoàn thiện bản vá bằng các lựa chọn cho từng chỗ trống, không thực thi code người học. */
export interface ClozeItem extends Base {
  kind: 'cloze';
  template: string;
  blanks: { key: string; label: string; options: string[]; answer: number; why: string }[];
}

/** Nhiều phép tính cùng một bài toán; chấm từng trường theo sai số tương đối/tuyệt đối đã công bố. */
export interface NumericItem extends Base {
  kind: 'numeric';
  fields: { label: string; unit: string; answer: number; relative?: number; absolute?: number; explain: string }[];
}

/** Chuỗi quyết định trong một sự cố. Nộp toàn bộ trước khi xem lời giải. */
export interface IncidentItem extends Base {
  kind: 'incident';
  evidence: string;
  stages: { title: string; prompt: string; options: { text: string; correct?: true; why: string }[] }[];
}

export type Cell = string | number | null;
/** Tính ngữ nghĩa truy vấn từ tập dữ liệu nhỏ; không chạy SQL người học trên máy chủ. */
export interface QueryItem extends Base {
  kind: 'query';
  dialect: 'SQLite';
  tables: { name: string; columns: string[]; rows: Cell[][] }[];
  setup: string;
  sql: string;
  columns: string[];
  expected: Cell[][];
  explain: string;
}

/** Chọn tập kiểm thử bao phủ lỗi trong ngân sách, có thể có nhiều lời giải hợp lệ. */
export interface TestLabItem extends Base {
  kind: 'testlab';
  contract: string;
  budget: number;
  faults: { id: string; label: string }[];
  tests: { label: string; input: string; expected: string; cost: number; catches: string[]; why: string }[];
  explain: string;
}

/** Mở bằng chứng có chi phí rồi kết luận; đoán đúng mà thiếu bằng chứng chỉ đạt một phần. */
export interface InvestigationItem extends Base {
  kind: 'investigation';
  symptoms: string;
  budget: number;
  tools: { id: string; label: string; cost: number; output: string }[];
  hypotheses: { text: string; correct?: true; why: string }[];
  evidenceSets: string[][];
  explain: string;
}

export type PracticeItem = ChoiceItem | MultiItem | OrderItem | EstimateItem | ReviewItem | OpenItem | BooleanItem | MatchItem | ClozeItem | NumericItem | IncidentItem | QueryItem | TestLabItem | InvestigationItem;
export type PracticeKind = PracticeItem['kind'];
