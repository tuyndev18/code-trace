# Server: đăng nhập GitHub / Google & lưu tiến độ học (SQLite)

Server nằm trong `server/`, dùng Express và module `node:sqlite` có sẵn trong Node (cần Node 22.5 trở lên).
Không cần cài database riêng: dữ liệu nằm trong một file SQLite (mặc định `data/codetrace.db`).

Nếu không chạy server, web vẫn hoạt động bình thường: nút đăng nhập bị ẩn và tiến độ chỉ lưu trong trình duyệt.

## 1. Tạo GitHub OAuth App

GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**

| Trường | Dev | Production |
|---|---|---|
| Homepage URL | `http://localhost:5173` | `https://<domain>` |
| Authorization callback URL | `http://localhost:5173/auth/github/callback` | `https://<domain>/auth/github/callback` |

Lấy **Client ID** và tạo **Client secret**.

## 1b. (Tuỳ chọn) Đăng nhập Google

Google Cloud Console → **APIs & Services → OAuth consent screen**: chọn External, điền tên app và email hỗ trợ, scope `openid`, `email`, `profile`. Khi còn ở chế độ Testing, thêm email của bạn vào **Test users**.

Rồi **Credentials → Create credentials → OAuth client ID → Web application**:

| Trường | Dev | Production |
|---|---|---|
| Authorized JavaScript origins | `http://localhost:5173` | `https://<domain>` |
| Authorized redirect URIs | `http://localhost:5173/auth/google/callback` | `https://<domain>/auth/google/callback` |

Điền `GOOGLE_CLIENT_ID` và `GOOGLE_CLIENT_SECRET` vào `.env`. Có thể bật GitHub, Google hoặc cả hai.

Đăng nhập Google dùng OpenID Connect với **PKCE (S256)** và **nonce**; server kiểm tra `iss`, `aud`, `exp`, `nonce` của ID token và chỉ lưu email đã được Google xác minh. Hai cách đăng nhập không tự gộp theo email: người dùng đăng nhập bằng một cách rồi bấm **Liên kết** ở trang Hồ sơ học tập để dùng chung một hồ sơ.

## 2. Cấu hình

```bash
cp .env.example .env    # rồi điền GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET
```

`.env` đã nằm trong `.gitignore`. Không commit file này.

## 3. Chạy

**Dev** (một lệnh):

```bash
npm run dev      # chạy cả server API (:8787, tự khởi động lại khi sửa) lẫn Vite (:5173, chuyển tiếp /api và /auth sang :8787)
```

Chỉ cần web mà không cần server: `npm run dev:web`. Chỉ chạy server: `npm run server`.

Mở http://localhost:5173 → nút **Đăng nhập** ở góc phải.

**Production** (một tiến trình phục vụ cả web lẫn API):

```bash
npm run build
APP_URL=https://<domain> npm start
```

Với pm2: `cp ecosystem.config.example.cjs ecosystem.config.cjs` (file này đã gitignore để mỗi máy chỉnh riêng), rồi `pm2 start ecosystem.config.cjs`. Cập nhật chỉ cần `pm2 restart trace`. Khi `NODE_ENV=production`, server lên ngay với bản `dist/` đang có, rồi nếu `src/` (hoặc `index.html`, `vite.config.ts`, `package.json`, `tsconfig.json`) mới hơn bản build thì tự chạy typecheck + `vite build` ở tiến trình con và chuyển sang giao diện mới khi xong (khoảng 45 giây). Lỗi typecheck/build thì giữ bản cũ và ghi vào `logs/pm2-error.log`. Tắt bằng `AUTO_BUILD=false`. Code trong `server/` vẫn cần restart như thường.

Đặt server sau reverse proxy có HTTPS (nginx, Caddy…). Khi `APP_URL` là `https://`, cookie tự bật `Secure`.

## 4. Kiểm thử

```bash
npm run test:server   # tạo DB tạm + phiên giả, gọi toàn bộ API, không cần tài khoản GitHub
```

## Thiết kế

| Bảng | Nội dung |
|---|---|
| `users` | login, tên, email (đã xác minh), avatar, bài đang học dở, mục tiêu tuần (`weekly_goal`) và hạn học xong lộ trình (`goal_date`) |
| `identities` | (provider, subject) → user: một tài khoản có thể có cả GitHub lẫn Google |
| `sessions` | **mã băm SHA-256** của token phiên, hạn dùng, user agent, lần dùng gần nhất (ghi tối đa 5 phút/lần) |
| `oauth_states` | `state` của OAuth (chống CSRF ở bước callback), sống 10 phút |
| `progress` | (user, bài) đã hoàn thành, thời điểm hoàn thành |
| `activity` | mở bài / hoàn thành / ôn tập theo ngày (streak, lịch học) |
| `bookmarks`, `notes` | bài đã lưu, ghi chú |
| `practice` | kết quả gần nhất với từng mục luyện tập (`item_id` trong `src/practice/*.ts`): `result` 0 sai / 1 một phần / 2 đúng, `score`, `choice`, `answer`, `attempts`, `correct` + lịch ôn (`interval_days`, `due_day`) |
| `self_checks`, `answers` | dữ liệu của tính năng tự chấm cũ (v4), không còn dùng; giữ lại để người dùng xuất dữ liệu |
| `study_time` | số giây học thực tế theo (ngày, bài); tối đa 4 giờ/bài/ngày |

Lịch ôn tập theo kết quả thật: sai → 1 ngày; đúng một phần → ×1.2 (2–30 ngày); đúng → ×2.5 (4–120 ngày). Làm lại trong cùng ngày không cộng dồn. Câu phỏng vấn: điểm = số ý chính đã nêu / tổng ý; đủ hết = đúng, từ 50% = một phần. Hàm `nextInterval` có ở cả `server/me.mjs` và `src/engine/me.ts`, phải giữ khớp.

Kết quả luyện tập lưu theo `item_id` (`<key chặng>.<slug>`): không đổi/xoá id đã phát hành. Kiểm tra nội dung bằng `npm run check:practice`.

Schema nâng cấp bằng `PRAGMA user_version` trong `server/db.mjs`: thêm migration mới vào **cuối** mảng `MIGRATIONS`, không sửa migration cũ.

**Bảo mật:**
- Không lưu access token của GitHub hay Google; chỉ dùng một lần để lấy danh tính.
- Cookie phiên `HttpOnly; SameSite=Lax` (và `Secure` khi chạy HTTPS). Database chỉ chứa mã băm của token, nên lộ file DB cũng không chiếm được phiên.
- Request ghi (`POST/PUT/DELETE /api/*`) bắt buộc có header `X-CodeTrace: 1`. Trang web khác không gửi được header này nếu không qua CORS preflight.
- `return` sau đăng nhập chỉ nhận đường dẫn nội bộ của app (`/courses/...`), chống open redirect.

**API:**

| Method | Đường dẫn | Mô tả |
|---|---|---|
| GET | `/auth/github?return=/#/...` | Bắt đầu đăng nhập |
| GET | `/auth/github/callback` | GitHub gọi lại |
| GET | `/auth/google?return=…[&link=1]` | Đăng nhập (hoặc liên kết thêm) bằng Google |
| GET | `/auth/google/callback` | Google gọi lại |
| DELETE | `/api/me/identities/:provider` | Gỡ một cách đăng nhập (phải còn ít nhất một) |
| POST | `/auth/logout` | Đăng xuất |
| GET | `/api/me` | Người dùng hiện tại (401 nếu chưa đăng nhập) |
| GET | `/api/progress` | Bài đã học + bài đang học dở |
| PUT | `/api/progress/:lessonId` | Đánh dấu đã học (idempotent) |
| DELETE | `/api/progress/:lessonId` | Bỏ đánh dấu |
| PUT | `/api/last-lesson` | `{ lessonId }` bài đang học |
| POST | `/api/progress/sync` | `{ done: [], lastLesson }` gộp tiến độ trong trình duyệt lên tài khoản |
| GET | `/api/me/summary` | Hồ sơ học tập: tiến độ, streak, lịch học, bookmark, ghi chú, tự đánh giá, hoạt động gần đây |
| GET / PUT / DELETE | `/api/me/bookmarks[/:lessonId]` | Danh sách / lưu / bỏ lưu bài |
| GET / PUT | `/api/me/notes/:lessonId` | Đọc / lưu ghi chú (tối đa 20.000 ký tự; gửi rỗng = xoá) |
| GET | `/api/me/practice` | `{ today, items }`: kết quả + ngày đến hạn của từng mục đã làm |
| PUT | `/api/me/practice/:id` | `{ result: 0-2, score?: 0-1, choice?: 0-9, answer?: string ≤ 5.000 }` ghi một lần làm, trả về lịch ôn mới |
| GET | `/api/me/notes` | Toàn bộ ghi chú (đầy đủ nội dung) cho Sổ ghi chú |
| POST | `/api/me/time` | `{ lessonId, seconds: 1-300 }` cộng thời gian học thực tế |
| PUT | `/api/me/goal` | `{ weeklyGoal: 0-50, goalDate }` (ngày "YYYY-MM-DD" hoặc null) |
| GET | `/api/me/sessions` | Thiết bị đang đăng nhập (id = 16 ký tự đầu của mã băm) |
| DELETE | `/api/me/sessions[/:id]` | Đăng xuất một thiết bị khác / mọi thiết bị khác |
| GET | `/api/me/export` | Tải toàn bộ dữ liệu của mình (JSON) |
| DELETE | `/api/me/account` | `{ confirm: "<login>" }` xoá tài khoản và mọi dữ liệu |
