/**
 * Ngân hàng bài luyện tập của lộ trình. Mỗi mục có đáp án thật, không phải tự chấm cảm tính.
 *
 * QUAN TRỌNG: kết quả của người học được lưu theo `id`. Không đổi/xoá `id` đã phát hành;
 * sửa nội dung thì giữ nguyên id, thêm câu mới thì đặt id mới.
 * id = `<key chặng>.<slug>` (chữ thường, số, gạch ngang), ví dụ `foundation.race-counter`.
 */

/** Câu trắc nghiệm một đáp án đúng. Mọi lựa chọn đều có `why`: vì sao đúng, hoặc vì sao sai (ngộ nhận phổ biến). */
export interface ChoiceItem {
  id: string;
  /** Key chặng trong lessons/track.ts. */
  phase: string;
  /** Bài học để xem lại khi trả lời sai (id bài). */
  lesson?: string;
  /**
   * predict: cho một tình huống/thiết lập, hỏi điều gì sẽ xảy ra.
   * debug:   cho triệu chứng/log/số liệu, hỏi nguyên nhân hoặc cách sửa đúng.
   * tradeoff: chọn phương án phù hợp nhất cho một yêu cầu cụ thể.
   */
  kind: 'predict' | 'debug' | 'tradeoff';
  prompt: string;
  /** Đoạn code/log/cấu hình minh hoạ (hiện bằng font mono). */
  code?: string;
  /** 3–4 lựa chọn, đúng một cái có `correct: true`. */
  options: { text: string; correct?: true; why: string }[];
}

/** Câu phỏng vấn mở: người học tự viết câu trả lời rồi so với đáp án mẫu và các ý chính. */
export interface OpenItem {
  id: string;
  phase: string;
  lesson?: string;
  kind: 'open';
  prompt: string;
  /** Đáp án mẫu ngắn gọn như khi trả lời phỏng vấn (3–6 câu). */
  answer: string;
  /** 3–5 ý chính người học phải nêu được; dùng để tự đối chiếu và tính điểm. */
  points: string[];
}

export type PracticeItem = ChoiceItem | OpenItem;
