# Algorithms & Foundations

Hai kho học tại `/algorithms` và `/foundations` ưu tiên cách chương trình thực thi và cách thuật toán giải bài toán. Có **67 bài chạy được**: 7 bài Foundations và 60 bài Algorithms. Đây là mô-đun độc lập với các bài Backend trong `src/lessons/`; không thay ID hoặc tiến độ của các bài đã có.

## Nội dung

| Kho | Nhóm | Số bài |
|---|---|---:|
| Foundations | Mô hình thực thi: trace, biến và tham chiếu, mảng, vòng lặp | 4 |
| Foundations | Tư duy trừu tượng: đệ quy, Big-O, máy trạng thái | 3 |
| Algorithms | Cấu trúc dữ liệu | 17 |
| Algorithms | Sắp xếp | 8 |
| Algorithms | Tìm kiếm và duyệt | 10 |
| Algorithms | Xử lý chuỗi | 3 |
| Algorithms | Quay lui | 3 |
| Algorithms | Quy hoạch động | 5 |
| Algorithms | Tham lam | 4 |
| Algorithms | Thuật toán đồ thị | 4 |
| Algorithms | Thao tác bit | 2 |
| Algorithms | Bài toán kinh điển | 4 |

Danh mục có tìm kiếm không phân biệt dấu tiếng Việt và điều hướng theo nhóm chủ đề. Mỗi trang chỉ hiện tối đa **8 lựa chọn bài trên desktop** hoặc **4 lựa chọn trên di động**, có nút Trang trước/Trang sau và số trang. Bộ lọc độ khó và trạng thái học nằm trong mục **Bộ lọc**. Mỗi bài có mã TypeScript, mô phỏng, tham số, tình huống mẫu, giải thích và một câu tự kiểm tra với lập luận đáp án.

## Giao diện hiện có của CodeTrace

Foundations và Algorithms là hai mục điều hướng chính độc lập trên thanh đầu trang, đồng thời có lối vào riêng trên rail bài học. Danh mục dùng `page`, `j-card`, `j-lesson`, `nav-link` và các nút có sẵn; không tạo một app shell hoặc hệ thống giao diện riêng.

Trên desktop, danh sách nhóm chủ đề nằm bên trái; bên phải là tối đa 8 bài gọn trong hai cột. Mỗi bài có minh họa nhỏ từ dữ liệu mô phỏng để phân biệt cấu trúc hoặc cách xử lý. Trên di động, chọn nhóm bằng `select` có sẵn và xem tối đa 4 bài mỗi trang. Không dựng toàn bộ 60 bài thành thẻ lớn hoặc một danh sách dài. Khi chọn nhóm hay đổi bộ lọc, danh mục trở về trang đầu; tìm kiếm luôn áp dụng trên toàn kho, đồng thời bỏ lựa chọn nhóm trước đó. Đánh dấu đã lưu, tiến độ và đường dẫn từng bài vẫn giữ nguyên.

Mỗi bài giữ đúng bốn phần của bài học CodeTrace:

1. **Tổng quan**: mục tiêu, nội dung mô phỏng, thời lượng và cách học.
2. **Mô phỏng**: sân khấu, player, giải thích bước và các tab **Code / Thử nghiệm / Log / Gợi ý**. Tham số và tình huống mẫu nằm trong **Thử nghiệm**. Khung mô phỏng vừa chiều cao màn hình; nội dung công cụ cuộn riêng để người học luôn xem được hình và điều khiển. Trên màn hình hẹp, **Gợi ý** mở mặc định và đồng bộ với bước đang xem.
3. **Bài giảng**: nội dung giải thích và mục lục.
4. **Tổng kết**: điểm chính, câu tự kiểm tra, đánh dấu đã học và chuyển bài tiếp theo.

Rail, điều khiển phát và panel code dùng trực tiếp `LessonRail`, `LessonControls`, `usePlayer` và `CodePanel` hiện có. Hình dùng `Stage`, `Box`, `Wire`, `Label`, `MiniTable` cùng hệ màu và font của các bài cũ. Các trang dùng stylesheet chung của ứng dụng; không có `curriculum.css`.

## Đường dẫn

- `/foundations`: toàn bộ nền tảng lập trình.
- `/foundations/execution-model`: nhóm mô hình thực thi.
- `/foundations/execution-model/variables-mutation`: tham chiếu, alias và bản sao.
- `/foundations/abstraction/recursion-call-stack`: đệ quy và từng stack frame.
- `/algorithms`: toàn bộ cấu trúc dữ liệu và thuật toán.
- `/algorithms/sorting`: nhóm sắp xếp.
- `/algorithms/sorting/bubble-sort`: một bài sắp xếp.
- `/algorithms/dp/coin-change`: quy hoạch động cho bài đổi tiền.

Đường dẫn ngắn `/<kho>/<id-bài>` được chuẩn hóa về `/<kho>/<nhóm>/<id-bài>`. Nhóm sai, bài không thuộc kho hoặc phần đường dẫn thừa trả trang không tìm thấy. Các danh mục, nhóm và bài đều được đưa vào metadata và sitemap khi build.

## Cách mô phỏng chạy

`build(inputs)` thực thi thuật toán trên dữ liệu đã kiểm tra và tạo một danh sách `TraceFrame`. Mỗi frame giữ bản chụp riêng của dữ liệu, dòng code, lời giải thích và các ô hoặc cạnh cần nhấn mạnh. Player hiển thị frame theo chỉ số, nên lùi và tua không chạy ngược các phép biến đổi dữ liệu.

Trong tab **Thử nghiệm**, thay tham số rồi bấm **Áp dụng dữ liệu**; dữ liệu hợp lệ tạo trace mới từ đầu. Nếu nhập sai, mô phỏng đang xem vẫn giữ nguyên và form báo lỗi. Tình huống mẫu chạy qua cùng hàm `build` như dữ liệu tự nhập.

Phím tắt của player hiện có, khi mở phần **Mô phỏng** và không đặt focus trong ô nhập hoặc điều khiển tương tác:

- `←` / `→`: lùi hoặc tiến một bước.
- `Space`: phát hoặc tạm dừng.
- `Home`: quay về bước đầu.
- `End`: đến bước cuối.

Các giới hạn kích thước giữ trace hữu hạn và dễ quan sát. Một số bài từ chối đầu vào rỗng; các bài có ngữ nghĩa rõ cho dữ liệu rỗng, như mảng hoặc tổng tiền tố trong Foundations, xử lý trực tiếp trường hợp đó. Những số đếm trong bài chỉ có ý nghĩa với thao tác được định nghĩa trong bài; chúng không phải benchmark thời gian chạy trên máy thật.

## Lưu kết quả trên thiết bị

Dữ liệu nằm trong `localStorage` với khóa `codetrace:curriculum:v1`. Khóa từng bài có dạng `<kho>/<id>` để tránh trùng tên giữa hai kho. Các bản ghi giữ:

- Đã lưu bài và đã hoàn thành.
- Ghi chú cá nhân.
- Đầu vào đã áp dụng và vị trí đang xem.
- Thời điểm ghé bài để mở lại bài gần nhất.

Phần này **chưa đồng bộ tài khoản hoặc giữa thiết bị**. Xóa dữ liệu trình duyệt sẽ xóa các bản ghi này; chế độ riêng tư hoặc chặn lưu trữ có thể khiến phiên sau không khôi phục được. Khi lưu trữ không khả dụng hoặc chứa JSON hỏng, người học vẫn có thể mở và chạy mô phỏng. Dữ liệu lưu cũ không được dùng làm mã thực thi.

## Phạm vi các mô hình

Code và trace là ví dụ giảng dạy có giới hạn, không phải thư viện production. Cần đọc giả định trong phần giải thích của từng bài. Ví dụ:

- Sudoku dùng bàn 4 × 4 để theo dõi được quá trình quay lui.
- Dijkstra dùng phép quét để chọn đỉnh gần nhất: O(V² + E), không giả vờ là bản priority queue.
- Minimum Spanning Tree dùng Kruskal và mô tả rõ kết quả là rừng khung khi đồ thị không liên thông.
- Các bài cây dùng chèn để minh họa bất biến và phép xoay; không thay thế toàn bộ API của cấu trúc dữ liệu thực tế.
- Các bài tìm mẫu và DP chuỗi chuyển đầu vào bằng `Array.from`. Chỉ số và độ dài tính theo phần tử của mảng ký tự này, nên emoji như `🙂` chiếm một vị trí. Đây không phải chỉ số UTF-16 của `String.indexOf`, cũng không gộp mọi cụm chữ có dấu kết hợp hoặc emoji nối thành một grapheme.
- Ngăn xếp Foundations biểu diễn frame logic, không ước lượng byte hay giới hạn stack của một runtime cụ thể.

Mã nguồn, câu chữ, tình huống mẫu và biểu diễn được biên soạn riêng cho CodeTrace. Hai trang VizLearn được dùng để tham khảo phạm vi chủ đề và tổ chức trải nghiệm; không dùng mã nguồn hoặc tài sản thiết kế của trang đó. Không có bước runtime tải nội dung bài từ VizLearn.

## Cấu trúc mã nguồn

| File | Trách nhiệm |
|---|---|
| `src/curriculum/types.ts` | Hợp đồng bài học, frame và kiểm tra đầu vào dùng chung |
| `src/curriculum/foundations.ts` | 7 bài Foundations |
| `src/curriculum/algorithms-core.ts` | 35 bài cấu trúc dữ liệu, sắp xếp và tìm kiếm |
| `src/curriculum/algorithms-advanced.ts` | 25 bài chuỗi, DP, quay lui, đồ thị và bài toán khác |
| `src/curriculum/index.ts` | Registry, nhóm và đường dẫn chuẩn |
| `src/curriculum/LabScene.tsx` | Vẽ mảng, bảng, bộ nhớ, stack, đồ thị và lưới bằng các primitive hiện có |
| `src/curriculum/storage.ts` | Bản ghi học tập trên trình duyệt |
| `src/pages/Curriculum.tsx` | Danh mục và không gian học |
| `src/engine/LessonPage.tsx` | Rail và player controls dùng chung |
| `src/engine/CodePanel.tsx` | Panel code, tô cú pháp và dòng hiện tại dùng chung |
| `src/engine/usePlayer.ts` | Phát, tạm dừng, tua và phím tắt hiện có |
| `src/styles.css` | Giao diện, responsive và theme chung của ứng dụng |
| `scripts/test-curriculum.mjs` | Kiểm tra ngữ nghĩa, dữ liệu, render, route và lưu trữ |

## Kiểm chứng

Chạy từ thư mục dự án:

```sh
node scripts/test-curriculum.mjs
npm run typecheck
npm run build
```

Script curriculum dùng Vite SSR để nạp các module thật, không mở cổng HTTP hoặc trình duyệt. Nó kiểm tra:

- Đủ 67 bài, 12 nhóm có nội dung, ID duy nhất trong từng kho và câu hỏi có chỉ số đáp án hợp lệ.
- Trace mặc định và mọi tình huống mẫu: tất định, không sửa đầu vào, không chia sẻ dữ liệu có thể sửa giữa frame, không có số NaN/Infinity trong dữ liệu hiển thị, dòng code hợp lệ.
- Render đầy đủ và thumbnail cho từng frame; nhãn đọc được, liên kết node tồn tại và hình học SVG hữu hạn.
- Đầu vào số, lựa chọn, dữ liệu rỗng và kích thước quá lớn được xử lý rõ ràng.
- Các thuộc tính thuật toán: sắp xếp và giữ đa tập, vị trí tìm kiếm, tổng cửa sổ và tiền tố, thứ tự cây, nghiệm N-Queens, hoán vị không trùng, các kết quả DP, đồ thị có hướng và chu trình âm.
- Chuẩn hóa route, đường dẫn sai, metadata và toàn bộ liên kết canonical; danh mục SSR chỉ hiện đúng trang đầu với tối đa 8 bài desktop hoặc 4 bài di động, đúng nhóm và điều hướng phân trang; lưu trữ khi dữ liệu hỏng hoặc bị chặn.
- Cấu trúc UI: danh mục và bài học dùng các class hiện có; đủ bốn phần, player/CodePanel dùng chung, hai mục điều hướng chính độc lập và không có stylesheet hay rail riêng cho curriculum.

Render SSR kiểm tra khả năng dựng giao diện và dữ liệu; nó không thay cho việc xem layout, điều khiển bằng bàn phím và tương tác trên trình duyệt thật. Việc thay kích thước màn hình, tốc độ phát và nhập dữ liệu trong UI cần được kiểm tra khi sửa giao diện hoặc player.
