import { useEffect, useState } from 'react';
import { api } from './auth';

/**
 * Dữ liệu riêng của người học: kết quả guest lưu cục bộ; bookmark, ghi chú và hồ sơ dùng tài khoản.
 * Bookmark và kết quả luyện tập được nạp một lần sau khi đăng nhập rồi giữ trong bộ nhớ (store nhỏ, không cần thư viện).
 */
function store<T>(initial: T) {
  let value = initial;
  const subs = new Set<(v: T) => void>();
  return {
    get: () => value,
    set(v: T) {
      value = v;
      subs.forEach((s) => s(v));
    },
    use(): T {
      const [v, setV] = useState(value);
      useEffect(() => {
        subs.add(setV);
        setV(value);
        return () => {
          subs.delete(setV);
        };
      }, []);
      return v;
    },
  };
}

/** Kết quả gần nhất của người học với một mục luyện tập + lịch ôn lại. */
export interface PState {
  id: string;
  phase: string;
  /** 0 sai, 1 đúng một phần, 2 đúng. */
  result: 0 | 1 | 2;
  /** Tỉ lệ ý chính đã nêu (câu mở). */
  score: number | null;
  /** Lựa chọn gần nhất (trắc nghiệm). */
  choice: number | null;
  /** Câu trả lời tự viết gần nhất (câu mở). */
  answer?: string | null;
  attempts: number;
  correct: number;
  /** Khoảng cách (ngày) tới lần ôn sau. */
  interval: number;
  /** Ngày đến hạn ôn lại 'YYYY-MM-DD' (giờ máy chủ). */
  dueDay: string;
  updatedAt: string;
  /** Cơ sở lịch ôn trong ngày cho kết quả lưu cục bộ; server tự tính hai giá trị này. */
  localDay?: string;
  localPrevInterval?: number;
}

/**
 * Mức nắm vững một mục, dùng cho chấm màu: undefined chưa làm, 0 sai lần gần nhất,
 * 1 đang nhớ (đúng nhưng mới ôn ít), 2 vững (đúng và đã giãn lịch ôn từ 10 ngày trở lên).
 */
export function mastery(p?: Pick<PState, 'result' | 'interval'>): 0 | 1 | 2 | undefined {
  if (!p) return undefined;
  if (p.result === 0) return 0;
  return p.result === 2 && p.interval >= 10 ? 2 : 1;
}

/** Đã nạp dữ liệu cá nhân (tức là đang đăng nhập). */
const ready = store(false);
const bookmarks = store<Set<string>>(new Set());
const GUEST_PRACTICE_KEY = 'codetrace.practice.guest.v1';
function readGuestPractice(): Map<string, PState> {
  try {
    if (typeof localStorage === 'undefined') return new Map();
    const parsed: unknown = JSON.parse(localStorage.getItem(GUEST_PRACTICE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return new Map();
    return new Map(parsed.filter((p): p is PState => p && typeof p.id === 'string' && /^[a-z0-9-]+\.[a-z0-9-]+$/.test(p.id) && [0,1,2].includes(p.result) && Number.isInteger(p.attempts) && p.attempts>0 && Number.isInteger(p.correct) && p.correct>=0 && p.correct<=p.attempts && Number.isFinite(p.interval) && typeof p.dueDay==='string').map((p)=>[p.id,p]));
  } catch { return new Map(); }
}
const practice = store<Map<string, PState>>(readGuestPractice());
const practiceSaveError = store('');
/** "Hôm nay" theo máy chủ, để so ngày đến hạn đúng quy ước với server. */
const serverToday = store<string>('');

export const useMeReady = ready.use;
export const useBookmarks = bookmarks.use;
export const usePractice = practice.use;
export const usePracticeSaveError = practiceSaveError.use;
export const useServerToday = serverToday.use;

/** Ngày hôm nay theo máy chủ (dự phòng: theo trình duyệt). */
export function todayKey(server: string) {
  if (server) return server;
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Số mục luyện tập đã đến hạn ôn hôm nay. */
export function useDueCount() {
  const c = usePractice();
  const t = todayKey(useServerToday());
  let n = 0;
  c.forEach((v) => v.dueDay <= t && n++);
  return n;
}

/**
 * Khoảng cách tới lần ôn sau theo kết quả (giữ khớp nextInterval trong server/me.mjs).
 * Chỉ dùng để hiển thị "gặp lại sau N ngày"; server mới là nơi quyết định.
 */
export function nextInterval(prev: number, result: number) {
  if (result === 0) return 1;
  if (result === 1) return Math.min(30, Math.max(2, Math.round(prev * 1.2)));
  return Math.min(120, Math.max(4, Math.round(prev * 2.5)));
}

export async function loadMe() {
  const [bm, pr] = await Promise.all([api<string[]>('/api/me/bookmarks'), api<{ today: string; items: PState[] }>('/api/me/practice')]);
  bookmarks.set(new Set(bm));
  serverToday.set(pr.today);
  practice.set(new Map(pr.items.map((p) => [p.id, p])));
  ready.set(true);
}

export function clearMe() {
  bookmarks.set(new Set());
  practice.set(readGuestPractice());
  practiceSaveError.set('');
  ready.set(false);
}

/** Bật/tắt bookmark (cập nhật giao diện ngay, lỗi thì hoàn tác). */
export async function toggleBookmark(lessonId: string) {
  const prev = bookmarks.get();
  const on = !prev.has(lessonId);
  const next = new Set(prev);
  if (on) next.add(lessonId);
  else next.delete(lessonId);
  bookmarks.set(next);
  try {
    await api(`/api/me/bookmarks/${lessonId}`, { method: on ? 'PUT' : 'DELETE' });
  } catch {
    bookmarks.set(prev);
  }
}

/** Guest lưu trên trình duyệt; tài khoản nhận lịch ôn từ server. Lỗi lưu được báo cho phòng luyện. */
export async function recordPractice(id: string, body: { result: 0 | 1 | 2; score?: number; choice?: number; answer?: string }) {
  practiceSaveError.set('');
  if (!ready.get()) {
    const old=practice.get().get(id), date=new Date(), day=todayKey('');
    const base=old?.localDay===day?(old.localPrevInterval??0):(old?.interval??0);
    const interval=nextInterval(base,body.result);
    date.setDate(date.getDate()+interval);
    const saved:PState={id,phase:id.split('.')[0],...body,score:body.score??null,choice:body.choice??null,attempts:(old?.attempts??0)+1,correct:(old?.correct??0)+(body.result===2?1:0),interval,localDay:day,localPrevInterval:base,dueDay:day,updatedAt:new Date().toISOString()};
    saved.dueDay=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    const next=new Map(practice.get()).set(id,saved);
    practice.set(next);
    try { localStorage.setItem(GUEST_PRACTICE_KEY,JSON.stringify([...next.values()])); }
    catch { practiceSaveError.set('Không ghi được bộ nhớ trình duyệt; kết quả chỉ còn trong phiên này.'); }
    return;
  }
  try {
    const saved = await api<PState>(`/api/me/practice/${id}`, { method: 'PUT', body });
    practice.set(new Map(practice.get()).set(id, saved));
  } catch {
    practiceSaveError.set('Chưa lưu được kết quả lên tài khoản. Kiểm tra kết nối và nộp lại câu này sau.');
  }
}

export const getNote = (lessonId: string) => api<{ body: string; updatedAt: string | null }>(`/api/me/notes/${lessonId}`);
export const saveNote = (lessonId: string, body: string) =>
  api<{ updatedAt: string | null }>(`/api/me/notes/${lessonId}`, { method: 'PUT', body: { body } });
export const getAllNotes = () => api<{ lessonId: string; body: string; updatedAt: string }[]>('/api/me/notes');

export const saveGoal = (weeklyGoal: number, goalDate: string | null) => api('/api/me/goal', { method: 'PUT', body: { weeklyGoal, goalDate } });

export interface SessionInfo {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  userAgent: string | null;
}
export const getSessions = () => api<SessionInfo[]>('/api/me/sessions');
export const revokeSession = (id: string) => api(`/api/me/sessions/${id}`, { method: 'DELETE' });
export const revokeOtherSessions = () => api<{ removed: number }>('/api/me/sessions', { method: 'DELETE' });

export interface Summary {
  today: string;
  user: {
    login: string;
    name: string | null;
    avatarUrl: string | null;
    createdAt: string;
    lastLesson: string | null;
    weeklyGoal: number;
    goalDate: string | null;
  };
  done: { lessonId: string; completedAt: string }[];
  activityDays: { day: string; count: number }[];
  streak: { current: number; best: number };
  activeDays: number;
  recent: { kind: 'visit' | 'done' | 'review'; lessonId: string; at: string }[];
  bookmarks: { lessonId: string; createdAt: string }[];
  notes: { lessonId: string; snippet: string; size: number; updatedAt: string }[];
  practice: PState[];
  review: { due: number; tried: number; attempts: number; correct: number };
  week: { done: number; days: number; seconds: number; start: string };
  studyDays: { day: string; seconds: number }[];
  topLessons: { lessonId: string; seconds: number }[];
  totalSeconds: number;
}
export const getSummary = () => api<Summary>('/api/me/summary');

export async function deleteAccount(login: string) {
  await api('/api/me/account', { method: 'DELETE', body: { confirm: login } });
}

/** Thời gian dạng "1 giờ 20 phút" / "45 phút" / "30 giây". */
export function fmtDuration(sec: number) {
  if (sec < 60) return `${sec} giây`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} phút`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} giờ ${m % 60} phút` : `${h} giờ`;
}

/** Ngày 'YYYY-MM-DD' → "thứ Hai, 1/12" hoặc "1/12/2026". */
export function fmtDay(day: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'numeric' }) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('vi-VN', opts);
}

/** Cộng n ngày vào 'YYYY-MM-DD'. */
export function addDays(day: string, n: number) {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(y, m - 1, d + n);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
