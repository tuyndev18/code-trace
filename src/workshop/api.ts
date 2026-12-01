export interface WorkshopField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'checkbox';
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
  placeholder?: string;
  required?: boolean;
}

export interface WorkshopAction {
  id: string;
  label: string;
  description?: string;
  fields: WorkshopField[];
}

export interface WorkshopLab {
  id: string;
  title: string;
  category: string;
  summary: string;
  brief: string;
  lessonIds: string[];
  skills: string[];
  estimatedMinutes: number;
  execution: string;
  executionNote?: string;
  starter?: string;
  actions: WorkshopAction[];
  criteria: string[];
}

export interface WorkshopEvidence {
  id: string;
  title: string;
  kind: 'table' | 'metrics' | 'log' | 'text' | 'code';
  text?: string;
  columns?: string[];
  rows?: unknown[][];
  metrics?: { label: string; value: string | number; unit?: string }[];
  passed?: boolean;
  createdAt?: string;
}

export interface WorkshopCheck {
  id: string;
  label: string;
  passed: boolean;
  detail?: string;
}

export interface WorkshopRunSummary {
  id: string;
  labId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface WorkshopRun extends WorkshopRunSummary {
  lab: WorkshopLab;
  inputsByAction?: Record<string, Record<string, string | number | boolean>>;
  evidence: WorkshopEvidence[];
  checks: WorkshopCheck[];
  feedback: string;
  history: { action: string; label: string; at: string; passed?: boolean }[];
  artifact?: string;
}

export interface WorkshopCatalog {
  labs: WorkshopLab[];
  runs: WorkshopRunSummary[];
}

export interface WorkshopCommand {
  revision: number;
  actionId: string;
  action: string;
  input: Record<string, string | number | boolean>;
}

/** Private server state is always read under the current session; no browser cache. */
export async function workshopApi<T>(path = '', options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const response = await fetch(`/api/me/workshop${path}`, {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CodeTrace': '1' },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => null) as { error?: string; message?: string } | null;
  if (!response.ok) {
    const fallback = response.status === 401
      ? 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục.'
      : response.status === 409
        ? 'Phiên thực hành đã thay đổi ở nơi khác. Bản mới nhất sẽ được tải lại; dữ liệu đang nhập vẫn được giữ.'
        : 'Chưa kết nối được phòng thực hành. Hãy thử lại.';
    throw Object.assign(new Error(payload?.error ?? payload?.message ?? fallback), { status: response.status });
  }
  return payload as T;
}

export const workshopPath = (labId?: string, runId?: string) => {
  const path = labId ? `/workshop/${encodeURIComponent(labId)}` : '/workshop';
  return runId ? `${path}?run=${encodeURIComponent(runId)}` : path;
};
