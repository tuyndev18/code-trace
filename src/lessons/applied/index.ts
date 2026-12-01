import { DATA_CASES } from './data';
import { SERVICES_CASES } from './services';
import { INFRA_CASES } from './infra';
import { ARCHITECTURE_CASES } from './architecture';
import { ARCH_DATA_CASES } from './architecture-data';
import { ARCH_SERVICES_CASES } from './architecture-services';
import { ARCH_INFRA_CASES } from './architecture-infra';
import { createAppliedLesson } from './factory';

export const APPLIED_CASES = [
  ...DATA_CASES, ...SERVICES_CASES, ...INFRA_CASES,
  ...ARCHITECTURE_CASES, ...ARCH_DATA_CASES, ...ARCH_SERVICES_CASES, ...ARCH_INFRA_CASES,
].sort((a, b) => a.order - b.order);
export const APPLIED_LESSONS = APPLIED_CASES.map(createAppliedLesson);
export const APPLIED_GROUPS = [
  { id: 'data', title: 'Dữ liệu & database', goal: 'Đọc bằng chứng ở DB, giữ tính đúng khi vận hành và chuyển dữ liệu.' },
  { id: 'services', title: 'API, bảo mật & tích hợp', goal: 'Bảo vệ ranh giới giữa client, dịch vụ, danh tính và nhà cung cấp.' },
  { id: 'infra', title: 'Hạ tầng & vận hành', goal: 'Chẩn đoán nút thắt tài nguyên, triển khai và khôi phục có kiểm chứng.' },
  { id: 'architecture', title: 'Kiến trúc & hệ phân tán', goal: 'Xác định phạm vi bảo đảm, xử lý quyền sở hữu, thứ tự và sự cố phân tán.' },
] as const;
export const appliedPhaseKey = (level: 'Middle' | 'Senior', group: string) => `applied-${level.toLowerCase()}-${group}`;
