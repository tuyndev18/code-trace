import { Router } from 'express';
import { db } from './db.mjs';
import { requireUser } from './auth.mjs';
import { getCatalog, verificationIds } from './lesson-challenges.mjs';

// Account-scoped preferences; skill and chapter completion are derived from evidence.
db.exec(`
  CREATE TABLE IF NOT EXISTS learning_preferences (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    timezone TEXT NOT NULL DEFAULT 'Asia/Bangkok',
    weekly_minutes INTEGER NOT NULL DEFAULT 90,
    selected_story TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS learning_story_selections (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    story_id TEXT NOT NULL,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, story_id)
  );
`);

const SKILLS = [
  { id: 'foundations', title: 'Nền tảng hệ thống', icon: '⌘', sections: ['net', 'os', 'arch', 'runtime', 'dsa'], labs: [], lesson: 'http-basics', outcome: 'Giải thích luồng request từ mạng tới runtime.' },
  { id: 'data', title: 'Dữ liệu đúng & truy vấn', icon: '▦', sections: ['db', 'bigdata'], labs: ['sql', 'migration'], lesson: 'indexing', outcome: 'Giữ dữ liệu đúng và kiểm chứng truy vấn bằng bằng chứng.' },
  { id: 'integrations', title: 'Tích hợp & hợp đồng API', icon: '⇄', sections: ['api'], labs: ['partner'], lesson: 'idempotency-key', outcome: 'Tích hợp an toàn khi đối tác chậm, lỗi hoặc gửi trùng.' },
  { id: 'performance', title: 'Hiệu năng & sức tải', icon: '↗', sections: ['scale'], labs: ['benchmark'], lesson: 'load-testing', outcome: 'Đo baseline và kiểm chứng thay đổi dưới cùng tải.' },
  { id: 'operations', title: 'Quan sát & vận hành', icon: '◉', sections: ['infra', 'eng'], labs: ['observability', 'response'], lesson: 'logging-tracing', outcome: 'Tìm dấu hiệu quan trọng và viết hướng dẫn xử lý dùng được.' },
  { id: 'resilience', title: 'Độ bền & phục hồi', icon: '⟳', sections: ['dist'], labs: ['faults', 'recovery'], lesson: 'retry-backoff', outcome: 'Giữ điều kiện nghiệp vụ đúng khi thành phần gặp lỗi.' },
  { id: 'security', title: 'Bảo mật ứng dụng', icon: '◇', sections: [], lessonIds: ['web-security', 'authorization-rbac', 'auth-session-jwt', 'password-hashing', 'oauth2-oidc'], labs: ['security'], lesson: 'authorization-rbac', outcome: 'Chứng minh quyền truy cập và chống các đường đi trái phép.' },
  { id: 'design', title: 'Phán đoán kiến trúc', icon: '△', sections: ['design', 'capstone', 'applied'], labs: ['design'], lesson: 'capacity-estimation', outcome: 'Bảo vệ quyết định bằng ràng buộc, số liệu và đánh đổi.' },
];
export const LEARNING_STORIES = [
  { id: 'safe-orders', title: 'Từ đơn hàng tới dữ liệu an toàn', subtitle: 'Một thay đổi nhỏ đi xuyên qua truy vấn, đối tác, migration và phục hồi.', icon: '▦', prerequisites: [], chapters: [
    { lab: 'sql', title: '01 · Đơn hàng chậm', task: 'Tìm truy vấn gây chậm và giữ đúng tập kết quả.' },
    { lab: 'partner', title: '02 · Đối tác gửi lại', task: 'Giữ một hiệu ứng nghiệp vụ khi request bị lặp.' },
    { lab: 'migration', title: '03 · Đổi dữ liệu khi đang chạy', task: 'Chuyển schema có kiểm tra và phương án dừng.' },
    { lab: 'recovery', title: '04 · Khôi phục có bằng chứng', task: 'Khôi phục dữ liệu và kiểm tra các điều kiện nghiệp vụ.' },
  ] },
  { id: 'first-oncall', title: 'Ca trực đầu tiên', subtitle: 'Đọc tín hiệu, đo tải, thử lỗi và bàn giao một runbook rõ ràng.', icon: '◉', prerequisites: [], chapters: [
    { lab: 'observability', title: '01 · Nhận tín hiệu', task: 'Chọn tín hiệu có thể phân biệt các giả thuyết.' },
    { lab: 'benchmark', title: '02 · Đo trước khi sửa', task: 'Thiết lập baseline và so sánh trong cùng điều kiện.' },
    { lab: 'faults', title: '03 · Thành phần ngừng đáp ứng', task: 'Kiểm chứng cách hệ thống phản ứng với lỗi.' },
    { lab: 'response', title: '04 · Bàn giao ca trực', task: 'Viết quy trình xử lý có điểm kiểm tra và quay lui.' },
  ] },
  { id: 'design-review', title: 'Bảo vệ thiết kế trước khi mở rộng', subtitle: 'Có bằng chứng về dữ liệu và bảo mật rồi mới bảo vệ đánh đổi kiến trúc.', icon: '△', prerequisites: ['sql', 'security'], chapters: [
    { lab: 'partner', title: '01 · Ranh giới với đối tác', task: 'Làm rõ hợp đồng và cách xử lý lỗi tích hợp.' },
    { lab: 'design', title: '02 · Quyết định có ràng buộc', task: 'Đưa ra thiết kế và giải thích vì sao phù hợp.' },
  ] },
];
const SLUG = { net: 'networking', os: 'operating-systems', arch: 'computer-architecture', runtime: 'runtime-languages', dsa: 'data-structures-algorithms', eng: 'software-engineering', api: 'api-security', db: 'database', bigdata: 'data-engineering', scale: 'scalability-reliability', dist: 'distributed-systems', infra: 'infrastructure-devops', design: 'system-design', capstone: 'capstone', applied: 'applied' };
const lessonUrl = (l) => `/courses/${SLUG[l.section]}/${l.id}`;
const labUrl = (id) => `/workshop/${encodeURIComponent(id)}`;
const all = (sql, uid) => db.prepare(sql).all(uid);
const hasTable = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const utcDate = (value) => new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : value.replace(' ', 'T') + 'Z');
const validZone = (zone) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }).format(); return true; } catch { return false; } };
export function learningPreferences(uid) {
  const p = db.prepare('SELECT timezone, weekly_minutes AS weeklyMinutes, selected_story AS selectedStory FROM learning_preferences WHERE user_id=?').get(uid);
  return p ?? { timezone: 'Asia/Bangkok', weeklyMinutes: 90, selectedStory: null };
}
function dayAt(date, zone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  return ['year', 'month', 'day'].map((key) => parts.find((p) => p.type === key).value).join('-');
}
const dayNumber = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 86400000);
const dayString = (number) => new Date(number * 86400000).toISOString().slice(0, 10);
function evidence(uid) {
  return {
    catalog: getCatalog(),
    done: all('SELECT lesson_id AS lessonId, completed_at AS at FROM progress WHERE user_id=?', uid),
    practice: all('SELECT item_id AS id, result, interval_days AS interval, due_day AS dueDay, updated_at AS at FROM practice WHERE user_id=?', uid),
    activity: all('SELECT kind, lesson_id AS lessonId, at FROM activity WHERE user_id=?', uid),
    nativeChallenges: all('SELECT lesson_id AS lessonId, verified_ids AS verifiedIds, completed_at AS at FROM lesson_challenges WHERE user_id=?', uid),
    workshops: hasTable('workshop_runs') ? all('SELECT id, lab_id AS lab, updated_at AS at, completed_at AS completedAt FROM workshop_runs WHERE user_id=?', uid) : [],
  };
}
function skillMap(e, today) {
  const done = new Set(e.done.map((r) => r.lessonId));
  const answers = new Map(e.practice.map((r) => [r.id, r]));
  return SKILLS.map((skill) => {
    const lessons = e.catalog.filter((l) => skill.sections.includes(l.section) || skill.lessonIds?.includes(l.id));
    const ids = new Set(lessons.flatMap((l) => l.questions.map((q) => q.id)));
    const answersFor = e.practice.filter((p) => ids.has(p.id));
    const missed = answersFor.filter((p) => p.result < 2);
    const due = answersFor.filter((p) => p.dueDay <= today);
    const correct = answersFor.filter((p) => p.result === 2);
    const passedLabs = [...new Set(e.workshops.filter((r) => r.completedAt && skill.labs.includes(r.lab)).map((r) => r.lab))];
    const nativeVerified = e.nativeChallenges.filter((r) => {
      const lesson = lessons.find((l) => l.id === r.lessonId);
      if (!lesson) return false;
      let saved;
      try { saved = JSON.parse(r.verifiedIds); } catch { return false; }
      const required = verificationIds(lesson);
      return Array.isArray(saved) && required.length > 0 && required.every((id) => saved.includes(id));
    }).length;
    const viewed = lessons.filter((l) => done.has(l.id)).length;
    const spaced = correct.filter((p) => p.interval >= 10);
    const applicationVerified = skill.labs.length > 0 ? skill.labs.every((id) => passedLabs.includes(id)) : nativeVerified >= 2;
    const strong = applicationVerified && spaced.length >= 2 && !due.length;
    const state = missed.length ? 'needs-review' : strong ? 'strong' : viewed || answersFor.length || passedLabs.length || nativeVerified ? 'learning' : 'unknown';
    const next = lessons.find((l) => l.questions.some((q) => answers.get(q.id)?.result < 2))
      ?? lessons.find((l) => !done.has(l.id)) ?? lessons.find((l) => l.id === skill.lesson) ?? lessons[0]
      ?? e.catalog.find((l) => l.id === skill.lesson);
    return { id: skill.id, title: skill.title, icon: skill.icon, outcome: skill.outcome, state,
      evidence: { viewed, tried: answersFor.length, correct: correct.length, needsReview: missed.length, due: due.length, verifiedLabs: passedLabs.length, nativeVerified },
      reason: state === 'unknown' ? 'Chưa có kết quả để kết luận.' : state === 'needs-review' ? `${missed.length} câu gần nhất cần củng cố.` : state === 'strong' ? `${skill.labs.length ? 'Đủ các lab trong nhóm' : 'Có ít nhất hai bài vận dụng được kiểm chứng'} và ít nhất hai câu đã ôn giãn cách; chưa có câu đến hạn.` : passedLabs.length || nativeVerified ? 'Đã có bằng chứng thực hành; tiếp tục luyện và ôn để củng cố.' : 'Đã bắt đầu học; cần thêm bằng chứng vận dụng.',
      next: next ? { title: next.title, href: lessonUrl(next), lessonId: next.id } : null,
      workshop: skill.labs.length ? { title: 'Kiểm chứng bằng thực hành', href: labUrl(skill.labs[0]) } : null,
      reviewHref: next ? `/practice?lesson=${encodeURIComponent(next.id)}` : '/review',
    };
  });
}
function storiesFor(uid, e) {
  const completed = new Set(e.workshops.filter((r) => r.completedAt).map((r) => r.lab));
  const selections = new Map(all('SELECT story_id AS id, started_at AS startedAt FROM learning_story_selections WHERE user_id=?', uid).map((r) => [r.id, r.startedAt]));
  return LEARNING_STORIES.map((story) => {
    const missing = story.prerequisites.filter((id) => !completed.has(id));
    const chapters = story.chapters.map((chapter, index) => ({ ...chapter,
      state: completed.has(chapter.lab) ? 'complete' : missing.length || story.chapters.slice(0, index).some((c) => !completed.has(c.lab)) ? 'locked' : 'ready',
      href: labUrl(chapter.lab),
    }));
    return { ...story, locked: missing.length > 0, missing, startedAt: selections.get(story.id) ?? null,
      completed: chapters.filter((c) => c.state === 'complete').length, chapters,
      next: chapters.find((c) => c.state === 'ready') ?? null };
  });
}
function weekly(e, preferences, now) {
  const today = dayAt(now, preferences.timezone), todayN = dayNumber(today);
  const weekday = new Date(todayN * 86400000).getUTCDay();
  const startN = todayN - (weekday + 6) % 7;
  const forWeek = (start) => {
    const inside = (value) => { if (!value) return false; const timestamp = utcDate(value); if (Number.isNaN(timestamp.getTime()) || timestamp > now) return false; const d = dayNumber(dayAt(timestamp, preferences.timezone)); return d >= start && d < start + 7; };
    const active = new Set(e.activity.filter((r) => inside(r.at)).map((r) => dayAt(utcDate(r.at), preferences.timezone)));
    e.workshops.filter((r) => inside(r.at)).forEach((r) => active.add(dayAt(utcDate(r.at), preferences.timezone)));
    e.nativeChallenges.filter((r) => inside(r.at)).forEach((r) => active.add(dayAt(utcDate(r.at), preferences.timezone)));
    return { start: dayString(start), end: dayString(start + 6), lessons: e.done.filter((r) => inside(r.at)).length,
      reviewActivities: e.activity.filter((r) => r.kind === 'review' && inside(r.at)).length,
      verifiedLabs: e.workshops.filter((r) => inside(r.completedAt)).length, activeDays: active.size };
  };
  const latest = [...e.activity.map((r) => r.at), ...e.practice.map((r) => r.at), ...e.workshops.map((r) => r.at), ...e.nativeChallenges.map((r) => r.at)]
    .filter(Boolean).map(utcDate).filter((d) => !Number.isNaN(d.getTime()) && d <= now).sort((a, b) => b.getTime() - a.getTime())[0];
  return { today, current: forWeek(startN), previous: forWeek(startN - 7), timezone: preferences.timezone,
    comparison: 'Tuần này đang diễn ra; tuần trước là đủ 7 ngày.',
    inactivityDays: latest ? Math.max(0, todayN - dayNumber(dayAt(latest, preferences.timezone))) : null };
}
export function learningOverview(uid, now = new Date()) {
  const preferences = learningPreferences(uid), e = evidence(uid), week = weekly(e, preferences, now);
  const skills = skillMap(e, week.today), stories = storiesFor(uid, e);
  const focus = skills.find((s) => s.state === 'needs-review') ?? skills.find((s) => s.state === 'learning') ?? skills[1];
  const nextStory = stories.find((s) => s.id === preferences.selectedStory && !s.locked && s.next) ?? stories.find((s) => !s.locked && s.next);
  const comebackActive = week.inactivityDays !== null && week.inactivityDays >= 7;
  const session = (comebackActive ? [
    { kind: 'review', title: 'Khởi động bằng 3 câu kiểm tra', minutes: 3, href: focus.next ? `/practice?lesson=${encodeURIComponent(focus.next.lessonId)}&quick=3` : '/practice?quick=3' },
    focus.next && { kind: 'lesson', title: `Xem lại điểm còn vướng: ${focus.next.title}`, minutes: 3, href: focus.next.href },
  ] : [
    focus.next && { kind: 'lesson', title: `Xem lại: ${focus.next.title}`, minutes: 5, href: focus.next.href },
    { kind: 'review', title: 'Luyện một nhóm câu để kiểm tra lại', minutes: 5, href: focus.reviewHref },
    nextStory?.next && { kind: 'workshop', title: nextStory.next.title, minutes: 10, href: nextStory.next.href },
  ]).filter(Boolean);
  return { preferences, skills, week, comeback: { active: comebackActive, inactivityDays: week.inactivityDays,
    title: week.inactivityDays >= 7 ? 'Bắt nhịp lại bằng một phiên ngắn' : 'Một bước nhỏ cho phiên học tiếp theo',
    session, minutes: session.reduce((n, s) => n + s.minutes, 0) },
    focus: { title: focus.title, reason: focus.reason, href: focus.next?.href ?? '/review' }, stories };
}

export const learningRouter = Router();
learningRouter.use(requireUser);
learningRouter.get('/overview', (req, res) => res.json(learningOverview(req.user.id)));
learningRouter.get('/stories', (req, res) => res.json({ stories: storiesFor(req.user.id, evidence(req.user.id)), selectedStory: learningPreferences(req.user.id).selectedStory }));
learningRouter.put('/preferences', (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => !['timezone', 'weeklyMinutes'].includes(k))) return res.status(400).json({ error: 'Chỉ nhận múi giờ và số phút học mỗi tuần.' });
  const old = learningPreferences(req.user.id);
  const timezone = body.timezone ?? old.timezone, minutes = body.weeklyMinutes ?? old.weeklyMinutes;
  if (typeof timezone !== 'string' || timezone.length > 80 || !validZone(timezone) || !Number.isInteger(minutes) || minutes < 15 || minutes > 1200) return res.status(400).json({ error: 'Múi giờ hoặc mục tiêu thời gian không hợp lệ.' });
  db.prepare(`INSERT INTO learning_preferences(user_id,timezone,weekly_minutes) VALUES(?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET timezone=excluded.timezone,weekly_minutes=excluded.weekly_minutes,updated_at=datetime('now')`).run(req.user.id, timezone, minutes);
  res.json(learningPreferences(req.user.id));
});
learningRouter.post('/stories/:id/start', (req, res) => {
  if (req.body && Object.keys(req.body).length) return res.status(400).json({ error: 'Tiến độ chương được xác nhận từ kết quả thực hành.' });
  const story = storiesFor(req.user.id, evidence(req.user.id)).find((s) => s.id === req.params.id);
  if (!story) return res.status(404).json({ error: 'Không có hành trình này.' });
  if (story.locked) return res.status(409).json({ error: 'Hoàn thành bài thực hành nền tảng trước.', missing: story.missing });
  db.prepare('INSERT INTO learning_story_selections(user_id,story_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(req.user.id, story.id);
  db.prepare(`INSERT INTO learning_preferences(user_id,selected_story) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET selected_story=excluded.selected_story,updated_at=datetime('now')`).run(req.user.id, story.id);
  res.json(storiesFor(req.user.id, evidence(req.user.id)).find((s) => s.id === story.id));
});
learningRouter.post('/tutor', (req, res) => {
  const { lessonId, frameIndex = 0, inputs = {}, mode = 'explain' } = req.body ?? {};
  const lesson = getCatalog().find((l) => l.id === lessonId);
  if (!lesson) return res.status(404).json({ error: 'Bài học không có trong danh mục.' });
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex > 10000 || !['explain', 'hint', 'check', 'tradeoff', 'next'].includes(mode)
    || !inputs || typeof inputs !== 'object' || Array.isArray(inputs) || Object.keys(inputs).length > 30) return res.status(400).json({ error: 'Ngữ cảnh trợ giảng không hợp lệ.' });
  const controls = lesson.controls ?? [];
  for (const [key, value] of Object.entries(inputs)) {
    const control = controls.find((c) => c.key === key);
    if (!control || !['string', 'number', 'boolean'].includes(typeof value) || typeof value === 'string' && value.length > 200 || control.type === 'select' && !control.options.some((o) => o.value === value)
      || control.type === 'range' && (typeof value !== 'number' || !Number.isFinite(value) || value < control.min || value > control.max)
      || control.type === 'toggle' && typeof value !== 'boolean') return res.status(400).json({ error: 'Tham số không thuộc bài học.' });
  }
  const answers = new Map(all('SELECT item_id AS id,result FROM practice WHERE user_id=?', req.user.id).map((r) => [r.id, r.result]));
  const question = lesson.questions.find((q) => answers.has(q.id) && answers.get(q.id) < 2) ?? lesson.questions.find((q) => !answers.has(q.id)) ?? lesson.questions[0];
  const selected = controls.filter((c) => inputs[c.key] !== undefined).map((c) => ({ label: c.label,
    value: c.type === 'select' ? c.options.find((o) => o.value === inputs[c.key])?.label : String(inputs[c.key]) }));
  const varied = controls.find((c) => c.type !== 'select' || c.options.length > 1);
  const observation = varied ? `Giữ các tham số khác cố định, chỉ đổi “${varied.label}”, rồi chạy lại từ đầu. Ghi bước đầu tiên xuất hiện khác biệt và đối chiếu code với log tại bước đó.`
    : 'Chạy lại từng bước. Tại chỗ trạng thái thay đổi, đối chiếu dòng code đang chạy với log và giải thích nguyên nhân.';
  const weak = question && answers.has(question.id) && answers.get(question.id) < 2;
  const explanation = mode === 'explain' ? lesson.summary : mode === 'hint' ? observation : mode === 'check' ? 'Trả lời câu kiểm tra bên dưới trước khi mở đáp án. Sau đó dùng mô phỏng để tìm một bằng chứng ủng hộ hoặc bác bỏ câu trả lời.'
    : mode === 'tradeoff' ? `Với “${lesson.short}”, hãy nêu điều kiện để cơ chế này hoạt động đúng. ${varied ? `Khi đổi “${varied.label}”, điều gì được cải thiện và chi phí nào có thể tăng?` : 'Nếu tăng tải hoặc một thành phần gặp lỗi, giả định nào cần kiểm chứng lại?'} Ghi lại số liệu hoặc bước mô phỏng làm bằng chứng; phần tóm tắt của bài là điểm xuất phát, chưa phải kết luận cho hệ thống thực tế.`
      : weak ? 'Kết quả gần nhất cho thấy còn một điểm cần củng cố. Dùng mô phỏng để kiểm tra giả thuyết trước khi làm lại câu luyện.' : 'Tự giải thích cơ chế bằng lời của bạn, rồi dùng câu luyện và bài thực hành để kiểm chứng.';
  res.json({ source: 'lesson-catalog', lessonId: lesson.id, title: lesson.title, mode, frameIndex,
    contextNote: `Bạn đang ở bước ${frameIndex + 1}. Hướng dẫn dựa trên nội dung và tham số của bài; chưa phân tích riêng trạng thái bên trong bước này.`,
    explanation, hint: observation, question: question ? { id: question.id, prompt: question.prompt, needsReview: Boolean(weak) } : null,
    inputs: selected, actions: [{ title: 'Luyện câu của bài', href: `/practice?lesson=${encodeURIComponent(lesson.id)}` }, { title: 'Xem bản đồ kỹ năng', href: '/learn?tab=skills' }],
    grounding: 'Hướng dẫn theo quy tắc từ bài học và kết quả tài khoản, không phải câu trả lời AI sinh tự do.' });
});

export function exportLearning(uid) {
  return { preferences: learningPreferences(uid), stories: all('SELECT story_id AS storyId, started_at AS startedAt FROM learning_story_selections WHERE user_id=?', uid) };
}
