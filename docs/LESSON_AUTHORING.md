# Hướng dẫn viết bài học CodeTrace

Mỗi bài học là **một file** `src/lessons/<id>.tsx`, `export default` một object `Lesson` (xem `src/engine/types.ts`).
Bài học là một mô phỏng *từng bước*: hàm `build(inputs)` sinh trước toàn bộ danh sách frame; player chỉ hiển thị frame thứ i,
nên lùi/tiến/tua luôn đúng.

Hai bài mẫu đầy đủ, đọc kỹ trước khi viết:
- `src/lessons/process-scheduling.tsx` — có Inputs (select/range), token di chuyển (`Mover`), bảng (`MiniTable`), Gantt.
- `src/lessons/request-journey.tsx` — mạng: máy, kernel, router, gói tin nhiều lớp (`Packet`), nhiều file code.

## Cấu trúc một bài

```tsx
import type { Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Stage, Box, Wire, Packet, Pill, Label, Mover, Html, MiniTable, Slots } from '../viz/primitives';

interface S { /* state thuần dữ liệu (structuredClone được): không để ReactNode/hàm trong state */ }

function build(inputs: Record<string, unknown>) {
  const r = recorder<S>({ ...trạng thái đầu... });
  r.step({ title: 'Tiêu đề bước', note: <p>Giải thích…</p>, code: 'server.js:3-5', log: log.os('...') }, (s) => { /* sửa state */ });
  return r.frames;
}
function View({ frame, index, inputs }: ViewProps<S>) { return <Stage>…</Stage>; }
function Explain() { return <>…</>; }

const lesson: Lesson<S> = { id, section, order, stage?, title, short, summary, code: [...], inputs?, defaults?, build, View, Explain, legend? };
export default lesson;
```

- **Giữ nguyên** `id`, `section`, `order`, `stage`, `title`, `short`, `summary` đang có trong file giữ chỗ (stub). **Không** đặt `draft`.
- `code`: 1–3 file. Có 2 loại:
  1. **Code ứng dụng backend → bắt buộc 5 ngôn ngữ** (người học chọn Go / Node.js / Java Spring / C# / Rust trên thanh trên panel,
     lựa chọn được nhớ cho mọi bài). Khai báo bằng `variants`, `source: ''`, `lang: 'go'`, `name` là tên logic không đuôi:
     ```tsx
     const SERVER: CodeFile['variants'] = {
       go:     { file: 'server.go',           source: `...` },
       node:   { file: 'server.ts',           source: `...` },   // Node.js + TypeScript
       java:   { file: 'CartController.java', source: `...` },   // Spring Boot
       csharp: { file: 'Program.cs',          source: `...` },   // ASP.NET Core / .NET
       rust:   { file: 'main.rs',             source: `...` },   // tokio / axum / sqlx…
     };
     code: [{ name: 'server', lang: 'go', source: '', variants: SERVER, caption: '...' }]
     ```
     Đánh **neo** ở cuối dòng tương ứng: `... «listen»`, nhiều neo: `«handler,route»` (neo bị ẩn khi hiển thị).
     Bước trỏ tới neo, không trỏ số dòng: `code: 'server:@listen'`, `code: 'server:@route,@header'`.
     **Mỗi neo dùng trong `build` phải có trong cả 5 bản.** Code thật, idiomatic, thư viện phổ biến
     (Go: net/http, database/sql/pgx, go-redis, sarama/segmentio; Node: node:http/express, pg, ioredis, kafkajs, amqplib;
     Java: Spring Boot, JdbcTemplate/JPA, Spring Data Redis, spring-kafka, spring-amqp; C#: ASP.NET Core minimal API, Npgsql/EF Core,
     StackExchange.Redis, Confluent.Kafka, RabbitMQ.Client; Rust: tokio, axum, sqlx, redis, rdkafka, lapin). Ngắn gọn 8–30 dòng.
     Mẫu tham khảo: `src/lessons/request-journey.tsx`. Dấu `` ` `` và `${` trong code phải escape (`` \` ``, `\${`).
  2. **Code không phụ thuộc ngôn ngữ** (SQL, shell, YAML, Dockerfile, nginx, PromQL, C của kernel, sơ đồ text) → một file,
     `lang`: sql | shell | yaml | c | text, trỏ bằng số dòng `code: 'schema.sql:3-5'` (`'a.sql:3'`, `'a.sql:2,7'`).
     **SQL dùng cú pháp PostgreSQL.** Không dùng `lang: 'js' | 'py'` cho code ứng dụng nữa.
- `log`: `log.app | log.os | log.net | log.warn | log.ok`, ngắn gọn kiểu log hệ thống.
- `inputs` + `defaults`: hầu hết bài nên có ít nhất 1 input có ý nghĩa (chọn thuật toán, bật mất gói, số client…).
  `build` phải xử lý mọi tổ hợp input.
- `legend`: giải thích màu đang dùng.

## Hình vẽ (sân khấu 960 × 540)

- Màu theo ngữ nghĩa `tone`: `app` (code/người dùng), `kernel` (OS/TCP), `net` (mạng/IP), `dns` (DNS, tím: cũng dùng làm màu nhấn thứ 4),
  `hw` (phần cứng/Ethernet), `danger`, `ok`, `muted`. Trong HTML/inline style dùng `var(--c-app)`, `var(--c-net)`…, `var(--muted)`, `var(--line-2)`, `var(--bg)`, `var(--panel-2)`.
- Font trong sân khấu là font viết tay (Patrick Hand, ~7px/ký tự ở cỡ 14); chữ mono ~6.7px/ký tự ở cỡ 11. Ước lượng độ rộng chữ
  để **không có chữ đè lên nhau hoặc tràn khỏi hộp**. `Box` vẽ title ở y+21, sub ở y+38: đặt nội dung bên trong từ y+50 trở xuống.
- Vật thể di chuyển (`Packet`, `Mover`, `Slots`) trượt mượt giữa các frame nếu giữ `key` ổn định. Gói khác nhau → key khác nhau.
- `Html` + `MiniTable` để vẽ bảng (bảng NAT, bảng định tuyến, fd table, page table…).
- Có thể vẽ SVG tự do (`rect`, `line`, `text`) với `className={`tone-${t}`}` và `style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }}`.
- Không sửa file dùng chung. Cần style riêng thì dùng inline style.

## Nội dung (tiếng Việt)

- Viết **nội dung gốc của riêng bạn**, không sao chép từ website nào.
- Câu ngắn, rõ, giọng thân thiện; thuật ngữ tiếng Anh giữ nguyên khi phổ biến (socket, handshake, buffer…).
- 15–35 bước cho mỗi bài. Mỗi bước: `title` ngắn, `note` 1–3 đoạn giải thích **vì sao** chứ không chỉ **cái gì**.
- Bước cuối là tổng kết, gợi ý thử đổi Inputs.
- `Explain` (tab Giải thích) gồm các mục `<h2>`: vì sao cần, cách hoạt động, ví dụ/bảng so sánh, lỗi hay gặp / hiểu nhầm,
  liên hệ thực tế với backend (lệnh để tự quan sát: `ss`, `tcpdump`, `dig`, `strace`, `EXPLAIN`, `git log --graph`…).
- Liên kết bài khác bằng `<a href="#/lesson/<id>">` với id có trong `src/lessons/index.ts`.

## Kiểm tra trước khi xong

Cần dev server đang chạy (`npm run dev -- --port 5181`).

1. `npx tsc --noEmit 2>&1 | grep "src/lessons/<id>"` không ra gì (lỗi của file khác thì bỏ qua: người khác đang sửa).
2. `node scripts/audit-lessons.mjs <id> [<id>...]` phải ra ✓. Script đi qua **mọi bước**, với mặc định **và từng giá trị
   của mỗi tham số**, báo lỗi JS, chữ ra ngoài sân khấu, chữ tràn khung (bị nén < 72%), bảng HTML bị cắt, chữ đè chữ.
3. `node scripts/check-code.mjs <id>` phải ra ✓: đủ 5 ngôn ngữ, mọi @neo có trong cả 5 bản, số dòng hợp lệ.
4. Chụp hình mô phỏng ở một bước để **tự xem ảnh**:
   `node scripts/shot-stage.mjs <id> <out.png> <bước> [key=value ...] [theme=dark]`.
   Lưu ảnh vào thư mục tạm của riêng bạn, đừng ghi đè file của người khác.
5. Không chạy `vite build`, không cài package, không sửa file ngoài các bài được giao.

## Lộ trình

Bài thuộc lộ trình Backend Senior được liệt kê trong `src/lessons/track.ts` (chặng, mục tiêu, câu hỏi tự kiểm tra).
Khi viết bài, đọc chặng chứa bài đó để nội dung khớp mục tiêu và trả lời được các câu hỏi tự kiểm tra của chặng.
