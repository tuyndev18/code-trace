import type { FC, ReactNode } from 'react';

/** Màu ngữ nghĩa dùng chung cho mọi bài học. */
export type Tone = 'app' | 'kernel' | 'net' | 'dns' | 'hw' | 'danger' | 'ok' | 'muted';

export type LogKind = 'app' | 'os' | 'net' | 'warn' | 'ok';
export interface LogEntry {
  kind: LogKind;
  text: string;
}

/**
 * Một "khung hình" của mô phỏng. Bài học sinh ra toàn bộ danh sách frame
 * ngay từ đầu (build), player chỉ việc hiển thị frame thứ i.
 * Nhờ vậy lùi/tiến/tua đều miễn phí và luôn đúng.
 */
export interface Frame<S> {
  state: S;
  /** Tiêu đề ngắn của bước. */
  title: string;
  /** Giải thích chi tiết cho bước này (hiện dưới sân khấu). */
  note: ReactNode;
  /**
   * File code và các dòng đang "chạy" ở bước này.
   * lines: số dòng (dùng cho file một ngôn ngữ: SQL, YAML, shell…).
   * anchors: tên neo «tên» gắn ở cuối dòng (dùng cho file nhiều ngôn ngữ, vì mỗi ngôn ngữ có số dòng khác nhau).
   */
  code?: { file: string; lines: number[]; anchors?: string[] };
  /** Các dòng log phát sinh ở bước này (log được cộng dồn). */
  log?: LogEntry[];
}

export type InputDef =
  | {
      key: string;
      label: string;
      type: 'select';
      options: { value: string; label: string }[];
      hint?: string;
    }
  | { key: string; label: string; type: 'range'; min: number; max: number; step?: number; hint?: string }
  | { key: string; label: string; type: 'toggle'; hint?: string };

export type InputValues = Record<string, string | number | boolean>;

/** Ngôn ngữ backend người học chọn để xem code mẫu. */
export type BackendLang = 'go' | 'node' | 'java' | 'csharp' | 'rust';

export const BACKEND_LANGS: { id: BackendLang; label: string; ext: string }[] = [
  { id: 'go', label: 'Go', ext: 'go' },
  { id: 'node', label: 'Node.js', ext: 'ts' },
  { id: 'java', label: 'Java Spring', ext: 'java' },
  { id: 'csharp', label: 'C#', ext: 'cs' },
  { id: 'rust', label: 'Rust', ext: 'rs' },
];

export type CodeLang = 'go' | 'js' | 'ts' | 'java' | 'csharp' | 'rust' | 'py' | 'c' | 'sql' | 'shell' | 'yaml' | 'text';

/** Một bản code của file theo một ngôn ngữ backend. */
export interface CodeVariant {
  /** Tên file hiển thị, vd "server.go", "PaymentController.java". */
  file: string;
  /** Mã nguồn; dòng nào cần tô sáng thì gắn «tên-neo» ở cuối (nhiều neo: «a,b»). Neo không hiển thị. */
  source: string;
}

export interface CodeFile {
  /** Khoá của file, dùng trong `code: 'khoá:...'` của bước. */
  name: string;
  lang: CodeLang;
  /** Mã nguồn mặc định (file một ngôn ngữ: SQL, YAML, shell, kernel C…). */
  source: string;
  /** Mô tả ngắn file này là gì (vd: "code của bạn", "kernel làm gì"). */
  caption?: string;
  /**
   * Bản theo từng ngôn ngữ backend. Có trường này thì panel Code cho chọn ngôn ngữ,
   * và bước mô phỏng nên trỏ theo neo: `code: 'server:@accept,@read'`.
   */
  variants?: Partial<Record<BackendLang, CodeVariant>>;
}

/**
 * Cấp độ người học, cũng là cấp độ của bài và của chặng trong lộ trình:
 * Cấp độ đo bằng việc làm được, không đo bằng số năm kinh nghiệm.
 *   Fresher  hiểu nền tảng: máy tính, mạng, HTTP, SQL chạy thế nào
 *   Junior   tự làm ra API đúng: bảo mật, deploy, dữ liệu đúng khi nhiều request cùng lúc
 *   Middle   vận hành sản phẩm thật: chịu tải, cache, hàng đợi, giám sát, xử lý sự cố
 *   Senior   thiết kế hệ thống lớn, phân tán: đánh đổi kiến trúc, quy mô, độ tin cậy
 */
export type Level = 'Fresher' | 'Junior' | 'Middle' | 'Senior';

/** `years` là nhãn ngắn hiển thị dưới tên cấp độ (giữ tên trường cho các trang đang dùng). */
export const LEVELS: { id: Level; years: string; desc: string }[] = [
  { id: 'Fresher', years: 'Hiểu nền tảng', desc: 'Giải thích được máy tính, mạng, HTTP và SQL hoạt động thế nào' },
  { id: 'Junior', years: 'Tự làm ra API', desc: 'Tự viết, bảo mật, deploy một API và giữ dữ liệu đúng khi nhiều request cùng lúc' },
  { id: 'Middle', years: 'Vận hành sản phẩm thật', desc: 'Làm hệ thống chịu tải: cache, hàng đợi, tối ưu, giám sát và xử lý sự cố' },
  { id: 'Senior', years: 'Thiết kế hệ thống lớn', desc: 'Thiết kế hệ thống phân tán quy mô lớn và cân nhắc đánh đổi kiến trúc' },
];
export const LEVEL_RANK: Record<Level, number> = { Fresher: 0, Junior: 1, Middle: 2, Senior: 3 };

export type Section =
  | 'net' | 'os' | 'arch' | 'runtime' | 'dsa' | 'eng' | 'api' | 'db' | 'bigdata' | 'scale' | 'dist' | 'infra' | 'design' | 'capstone' | 'applied';

export interface ViewProps<S> {
  frame: Frame<S>;
  index: number;
  inputs: InputValues;
}

export interface Lesson<S = any> {
  id: string;
  section: Section;
  /** Thứ tự trong lộ trình học (net: 100–199, os: 200–299, capstone: 300+). */
  order: number;
  /** Giai đoạn 1–8 trong lộ trình Networking (chỉ với section 'net'). Xem lessons/stages.ts. */
  stage?: number;
  /** Bài chưa viết xong (hiện nhãn "Sắp có"). */
  draft?: boolean;
  /** Cấp độ phù hợp. Xem LEVELS bên dưới. */
  level?: Level;
  title: string;
  /** Tên ngắn hiện ở sidebar. */
  short: string;
  /** 1–2 câu mô tả bài học. */
  summary: string;
  code: CodeFile[];
  inputs?: InputDef[];
  defaults?: InputValues;
  build: (inputs: InputValues) => Frame<S>[];
  View: FC<ViewProps<S>>;
  Explain: FC;
  legend?: { tone: Tone; label: string }[];
}

export const SECTION_LABEL: Record<Section, string> = {
  net: 'Networking cho Backend',
  os: 'Hệ điều hành',
  arch: 'Kiến trúc máy tính',
  runtime: 'Runtime & ngôn ngữ lập trình',
  dsa: 'Cấu trúc dữ liệu & giải thuật',
  eng: 'Kỹ thuật phần mềm',
  api: 'API & bảo mật',
  db: 'Database',
  bigdata: 'Dữ liệu lớn & phân tích',
  scale: 'Mở rộng & độ tin cậy',
  dist: 'Hệ phân tán',
  infra: 'Hạ tầng & DevOps',
  design: 'System design',
  capstone: 'Tổng hợp',
  applied: 'Thực chiến Middle & Senior',
};

/** Tên ngắn cho thanh điều hướng trên cùng. */
export const SECTION_SHORT: Record<Section, string> = {
  net: 'Networking',
  os: 'Hệ điều hành',
  arch: 'Kiến trúc',
  runtime: 'Runtime',
  dsa: 'Giải thuật',
  eng: 'Kỹ thuật PM',
  api: 'API',
  db: 'Database',
  bigdata: 'Dữ liệu lớn',
  scale: 'Mở rộng',
  dist: 'Phân tán',
  infra: 'DevOps',
  design: 'System design',
  capstone: 'Tổng hợp',
  applied: 'Thực chiến nâng cao',
};

/**
 * Thứ tự hiển thị các section. Order bài: net 1xx, os 2xx, arch 3xx, runtime 4xx, db 5xx, dist 6xx, api 70x–71x, scale 72x–73x,
 * infra 74x–75x, design 76x, bigdata 77x, dsa 80x, eng 85x, capstone 9xx.
 */
export const SECTIONS: Section[] = ['net', 'os', 'runtime', 'dsa', 'eng', 'api', 'db', 'infra', 'scale', 'dist', 'bigdata', 'design', 'arch', 'capstone', 'applied'];
