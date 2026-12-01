import { CORE_ALGORITHMS } from './algorithms-core';
import { ADVANCED_ALGORITHMS } from './algorithms-advanced';
import { FOUNDATION_LESSONS } from './foundations';
import type { CurriculumTrack, LabLesson } from './types';

export const LAB_LESSONS: LabLesson[] = [...FOUNDATION_LESSONS, ...CORE_ALGORITHMS, ...ADVANCED_ALGORITHMS];
export const TRACKS = {
  foundations: { title: 'Foundations', vietnamese: 'Nền tảng lập trình', description: 'Hiểu từng dòng code thay đổi bộ nhớ, luồng thực thi và trạng thái chương trình như thế nào.' },
  algorithms: { title: 'Algorithms', vietnamese: 'Cấu trúc dữ liệu & thuật toán', description: 'Nhìn thấy ý tưởng đằng sau thuật toán. Tự đổi dữ liệu, đi từng bước và hiểu vì sao nó đúng.' },
} as const;
export const LAB_GROUPS: { id: string; track: CurriculumTrack; title: string; description: string }[] = [
  { id: 'execution-model', track: 'foundations', title: 'Mô hình thực thi', description: 'Dòng lệnh, biến và bộ nhớ — những viên gạch đầu tiên.' },
  { id: 'abstraction', track: 'foundations', title: 'Tư duy trừu tượng', description: 'Từ lời gọi hàm đến độ phức tạp và máy trạng thái.' },
  { id: 'data-structures', track: 'algorithms', title: 'Cấu trúc dữ liệu', description: 'Cách tổ chức dữ liệu quyết định cách giải bài toán.' },
  { id: 'sorting', track: 'algorithms', title: 'Sắp xếp', description: 'So sánh, đổi chỗ, chia nhỏ và ghép lại.' },
  { id: 'search', track: 'algorithms', title: 'Tìm kiếm & duyệt', description: 'Thu hẹp không gian tìm kiếm qua từng quyết định.' },
  { id: 'strings', track: 'algorithms', title: 'Xử lý chuỗi', description: 'Tận dụng cấu trúc của văn bản để tìm mẫu nhanh hơn.' },
  { id: 'backtracking', track: 'algorithms', title: 'Quay lui', description: 'Thử một lựa chọn, phát hiện mâu thuẫn, rồi quay lại.' },
  { id: 'dp', track: 'algorithms', title: 'Quy hoạch động', description: 'Giải bài toán con một lần, dùng lại kết quả nhiều lần.' },
  { id: 'greedy', track: 'algorithms', title: 'Tham lam', description: 'Khi nào lựa chọn tốt ngay bây giờ dẫn đến lời giải tốt nhất?' },
  { id: 'graph', track: 'algorithms', title: 'Thuật toán đồ thị', description: 'Đường đi, kết nối và thứ tự phụ thuộc.' },
  { id: 'bit-manipulation', track: 'algorithms', title: 'Thao tác bit', description: 'Làm việc trực tiếp với biểu diễn nhị phân.' },
  { id: 'classic-problems', track: 'algorithms', title: 'Bài toán kinh điển', description: 'Ghép các kỹ thuật thành lời giải có thể giải thích được.' },
];
export function labById(track: CurriculumTrack, id: string): LabLesson | undefined {
  return LAB_LESSONS.find(lesson => lesson.track === track && lesson.id === id);
}
export function labHref(track: CurriculumTrack, lesson?: Pick<LabLesson, 'id' | 'group'>, group?: string): string {
  return `/${track}${lesson ? `/${lesson.group}/${lesson.id}` : group ? `/${group}` : ''}`;
}
