import type { CodeFile } from '../../engine/types';
import { finite, type AppliedCase, type CaseMetric } from './types';

const m = (label: string, value: number, unit: string, target?: number, minimum = false): CaseMetric =>
  ({ label, value: finite(value), unit, ...(target === undefined ? {} : { target, minimum }) });
const shell = (lines: string[]): CodeFile[] => [
  { name: 'runbook.sh', lang: 'shell', source: lines.join('\n'), caption: 'Runbook ví dụ; thay namespace, tên workload và đường dẫn theo môi trường thử nghiệm' },
];

export const INFRA_CASES: AppliedCase[] = [
  {
    id: 'ops-cpu-throttling', order: 1050, group: 'infra', level: 'Middle',
    title: "API CPU thấp nhưng p99 cao: điều tra quota cgroup", short: 'CPU throttling',
    summary: 'Đọc cpu.stat, tách CPU trung bình khỏi quota từng chu kỳ và chọn tăng quota hay giới hạn việc tính toán.',
    context: 'API tạo PDF dùng bốn worker trong pod giới hạn một CPU. Dashboard theo phút chỉ 65%, nhưng request nhỏ đứng chờ gần 100 ms mỗi đợt xuất báo cáo.',
    invariant: 'Trong cửa sổ 60 giây, hàng đợi PDF không tăng và tổng CPU yêu cầu không vượt CPU được cấp.',
    assumptions: ['Cơ sở 40 PDF/s, mỗi PDF cần 30 ms CPU; tải nhân trên tốc độ đến.', "Quota 100 ms mỗi chu kỳ 100 ms. Mô hình dùng công suất trung bình, không dự đoán chính xác p99.", 'Tiêm lỗi: template mới tăng CPU mỗi PDF thêm 50%.'],
    systems: ['API nhận PDF', 'Worker tính', 'cgroup CPU', 'Hàng đợi PDF'],
    evidence: [
      { source: 'cpu.stat', observation: 'nr_throttled tăng 800 trong 1.000 chu kỳ khi tạo PDF.', interpretation: 'Task còn muốn chạy nhưng quota đã hết; trung bình theo phút che các đợt bị dừng.' },
      { source: 'CPU profile', observation: 'Hàm render biểu đồ chiếm 70% mẫu, không phải chờ database.', interpretation: 'Tăng connection pool không giải quyết thiếu CPU tính.' },
      { source: 'Trace request', observation: 'Các span xử lý nhẹ cùng dừng khi bốn worker render bắt đầu.', interpretation: 'Các worker dùng chung ngân sách cgroup với handler API.' },
    ],
    diagnosis: "Công việc cần 1,2 CPU ở tải cơ sở nhưng chỉ được một CPU. Nhiều worker tiêu quota sớm trong chu kỳ; cần tăng ngân sách hoặc giảm CPU trên mỗi việc.",
    strategies: [
      { name: 'Giữ quota, thêm worker', mechanism: 'Tăng số worker lên tám nhưng vẫn chỉ có một CPU.', tradeoff: 'Tăng tranh chấp, không tăng công suất CPU; rẻ khi tải vốn thấp.' },
      { name: 'Hai CPU và worker có trần', mechanism: 'Cấp hai CPU, giữ concurrency bốn và hàng đợi có giới hạn.', tradeoff: 'Tốn thêm CPU đặt trước; cần node còn dung lượng để pod lên được.' },
      { name: 'Cache phần biểu đồ', mechanism: 'Giữ một CPU nhưng tái dùng biểu đồ; CPU/PDF còn 15 ms theo benchmark giả định.', tradeoff: 'Nhanh và rẻ với template ổn định; template lỗi mới chỉ giảm còn 24 ms/PDF và phải có cache key đúng.' },
    ], recommended: 1,
    code: shell(['kubectl top pod -n print', 'kubectl exec -n print deploy/pdf -- cat /sys/fs/cgroup/cpu.max', 'kubectl exec -n print deploy/pdf -- cat /sys/fs/cgroup/cpu.stat', 'kubectl set resources -n print deployment/pdf --requests=cpu=2,memory=512Mi --limits=cpu=2,memory=512Mi', 'kubectl set env -n print deployment/pdf PDF_WORKERS=4', 'kubectl rollout status -n print deployment/pdf', 'kubectl exec -n print deploy/pdf -- cat /sys/fs/cgroup/cpu.stat', 'kubectl top pod -n print', 'kubectl logs -n print deploy/pdf --since=5m']),
    runbook: [
      { title: 'Chụp quota và bộ đếm', note: 'Lấy hai mẫu cpu.stat cách nhau, đối chiếu request rate và profile; không kết luận từ CPU trung bình.', code: 'runbook.sh:1-3' },
      { title: 'Canary hai CPU', note: 'Kiểm tra node có chỗ, cập nhật nguồn cấu hình triển khai rồi thử một canary trước khi mở rộng.', code: 'runbook.sh:4-6' },
      { title: 'Đo lại ở cùng tải', note: "So throttle, hàng đợi và p99 ở cùng template; tăng tải thêm 50% rồi thử template nặng.", code: 'runbook.sh:7-9' },
    ],
    fault: 'Template mới làm CPU/PDF tăng 50%', rollback: 'Nếu pod Pending hoặc throughput không tăng như dự tính, dừng rollout, trả cấu hình trước và tạm giới hạn số job nhận; không để queue vô hạn.',
    verification: ['So CPU-seconds/job bằng profile trước và sau.', 'Hàng đợi không tăng trong 60 giây ở tải cơ sở.', 'Kiểm tra cả handler nhẹ khi worker tính đang chạy.'],
    followUp: 'Đo CPU/PDF thật của hai template và thay số vào mô hình; so chi phí hai CPU với cache có invalidation.',
    assess: ({ strategy, load, fault }) => {
      const rate = 40 * load, cpuMs = strategy === 2 ? (fault ? 24 : 15) : 30 * (fault ? 1.5 : 1);
      const cores = strategy === 1 ? 2 : 1, demand = rate * cpuMs / 1000, capacity = cores * 1000 / cpuMs;
      const backlog = Math.max(0, rate - capacity) * 60;
      return { metrics: [m('CPU cần', demand, 'CPU', cores), m('CPU được cấp', cores, 'CPU'), m('Khả năng xử lý', capacity, 'PDF/s', rate, true), m("Queue sau 60 s", backlog, 'job', 0)], invariantHolds: backlog === 0,
        outcome: " Với " + finite(cpuMs) + ' ms CPU/PDF, công suất là ' + finite(capacity) + ' PDF/s; queue tăng ' + finite(backlog) + ' job trong 60 giây.' };
    },
    review: { prompt: "Pod chỉ được một CPU và p99 đã nhảy khi xuất PDF. Dòng nào là thay đổi làm tình hình xấu hơn?", lines: ['apiVersion: apps/v1', 'kind: Deployment', 'spec:', '  template:', '    spec:', '      containers:', '      - name: pdf', '        resources:', '          limits: {cpu: "1", memory: "512Mi"}', '        env:', '        - {name: PDF_WORKERS, value: "32"}'], bugs: [{ line: 11, why: 'Tăng tới 32 worker CPU không tăng quota một CPU và làm tranh chấp nặng hơn; phải đo và đặt trần phù hợp.' }], explain: 'Không coi giới hạn CPU là sai tự động; lỗi là tăng concurrency CPU rất lớn khi quota và nguyên nhân throttle đã được xác nhận.' },
    estimate: { prompt: '40 PDF/s, mỗi PDF 30 ms CPU. Tối thiểu cần bao nhiêu CPU trung bình, bỏ qua overhead và headroom?', answer: 1.2, unit: 'CPU', solution: "40 × 0,030 = 1,2 CPU. Production còn cần headroom và thử burst." },
    signals: [{ text: 'nr_throttled tăng là bằng chứng quota có tác động.', correct: true, why: 'Cần dùng chênh lệch bộ đếm trong khoảng đo.' }, { text: 'CPU theo phút thấp chứng minh không thể thiếu CPU.', correct: false, why: 'Quota hoạt động trong chu kỳ ngắn hơn.' }, { text: 'Thêm worker luôn tăng công suất khi quota giữ nguyên.', correct: false, why: 'Tổng CPU được cấp không đổi.' }, { text: 'Cần so CPU/job cùng template trước khi chọn cache.', correct: true, why: 'Thay đổi workload làm phép so mất ý nghĩa.' }],
    references: [{ title: 'Linux cgroup v2: cpu.max và cpu.stat', url: 'https://docs.kernel.org/admin-guide/cgroup-v2.html' }],
  },
  {
    id: 'ops-fd-exhaustion', order: 1051, group: 'infra', level: 'Middle',
    title: 'EMFILE sau vài giờ: tìm file descriptor bị giữ', short: 'FD exhaustion',
    summary: 'Phân biệt giới hạn fd thấp với rò rỉ socket/file và tính thời gian tới khi accept thất bại.',
    context: 'Gateway tải tài liệu chạy ổn sau restart rồi trả 502 sau vài giờ. Log accept báo EMFILE; số fd tăng theo số lần client bỏ download.',
    invariant: 'Sau 10 phút, FD demand còn dưới RLIMIT_NOFILE hiệu dụng và không tích luỹ fd cho request đã kết thúc.',
    assumptions: ['Cơ sở 200 request/s; gateway HTTP/1.1 giữ đồng thời một socket client và một socket upstream cho mỗi request, không multiplex. Sau abort, client đóng còn một fd upstream bị leak ở 1% request nếu chưa sửa.', 'Có 300 fd nền; hai socket phục vụ cùng sống 2 giây, quan sát 600 giây. Giả định soft limit bằng hard limit trong từng phương án.', 'Tiêm lỗi: upstream chậm làm thời gian phục vụ tăng từ 2 lên 8 giây. Mô hình tính FD demand; vượt trần nghĩa là accept/open bị từ chối, không phải kernel tạo được fd vượt limit.'],
    systems: ['Client download', 'Gateway', 'FD table', 'Upstream file'],
    evidence: [
      { source: '/proc/PID/fd', observation: 'Có nhiều socket CLOSE_WAIT của các request đã huỷ.', interpretation: 'Ứng dụng không đóng fd ở nhánh huỷ; không chỉ là tải đồng thời.' },
      { source: 'limits', observation: 'Max open files là 1.024, số fd đạt 1.023 trước 502.', interpretation: 'EMFILE là giới hạn mỗi process, cần phân biệt với ENFILE toàn hệ thống.' },
      { source: 'Request cancellation', observation: 'Nhánh thành công có finally, nhánh client abort bỏ qua cleanup.', interpretation: 'Restart chỉ xoá triệu chứng; cần đóng nguồn stream ở mọi đường thoát.' },
    ], diagnosis: 'Leak làm fd tăng theo thời gian. Nâng limit có thể mua thời gian nhưng không tạo đường giải phóng cho request đã chết.',
    strategies: [
      { name: 'Chỉ nâng limit', mechanism: 'Tăng RLIMIT_NOFILE từ 1.024 lên 8.192, giữ leak.', tradeoff: 'Ít rủi ro thay code nhưng vẫn cạn sau đủ lâu và giữ tài nguyên upstream.' },
      { name: 'Cleanup ở trần 1.024', mechanism: 'Đóng upstream khi response đóng; loại fd tích luỹ nhưng không tăng sức chứa đồng thời.', tradeoff: 'Giải quyết leak; khi upstream chậm vẫn có thể vượt 1.024 fd.' },
      { name: 'Cleanup và trần 4.096', mechanism: 'Sửa cleanup, đặt limit 4.096 và kiểm FD demand ở tải dự kiến.', tradeoff: 'Cần test abort và cấu hình service manager; khi tải vượt ngân sách vẫn phải thêm admission control.' },
    ], recommended: 2,
    code: shell(['pid=$(pgrep -n gateway)', 'cat /proc/$pid/limits', 'find /proc/$pid/fd -maxdepth 1 -type l | wc -l', 'lsof -nP -p "$pid"', 'systemctl cat gateway.service', 'systemctl show gateway.service -p LimitNOFILE', 'ss -tanp state close-wait', 'journalctl -u gateway.service --since "10 min ago"', 'cat /proc/$pid/limits']),
    runbook: [
      { title: 'Xác nhận fd tích luỹ', note: 'Đếm fd theo loại và theo thời gian; so với request abort thay vì nâng limit ngay.', code: 'runbook.sh:1-4' },
      { title: 'Sửa cleanup và limit', note: 'Gắn huỷ stream với response close, test đường abort; đặt LimitNOFILE=4096 trong cấu hình service rồi triển khai canary.', code: 'runbook.sh:5-6' },
      { title: 'Lặp tải có abort', note: 'Sau khi upstream chậm và client ngắt, fd phải trở về nền; kiểm tra limit đã áp vào process mới.', code: 'runbook.sh:7-9' },
    ], fault: 'Upstream giữ fd 8 giây thay vì 2 giây', rollback: 'Nếu sửa cancellation làm download hợp lệ bị cắt, quay lui canary và tạm giảm concurrency; giữ limit đã đánh giá được với RAM.',
    verification: ['Fd trở về khoảng 300 sau khi dừng tải.', 'Nhánh abort cũng đóng upstream, không còn CLOSE_WAIT tăng đều.', 'Đo fd peak khi upstream chậm 8 giây.'],
    followUp: 'Viết thử tải ngắt kết nối ở đầu, giữa và cuối body; vẽ số fd theo thời gian.',
    assess: ({ strategy, load, fault }) => {
      const rate = 200 * load, active = 2 * rate * (fault ? 8 : 2), leaked = strategy === 0 ? rate * 0.01 * 600 : 0;
      const limit = [8192, 1024, 4096][strategy], fds = 300 + active + leaked;
      return { metrics: [m('Active FD demand', active, 'fd'), m('FD leak nếu đủ chỗ', leaked, 'fd', 0), m('FD demand cuối cửa sổ', fds, 'fd', limit - 1), m('RLIMIT hiệu dụng', limit, 'fd')], invariantHolds: fds < limit && leaked === 0,
        outcome: 'FD demand sau 600 giây là ' + finite(fds) + ', gồm ' + finite(leaked) + ' fd leak nếu chưa bị chặn; limit ' + limit + '. Khi demand vượt trần, accept/open sẽ lỗi thay vì tạo đủ số fd này.' };
    },
    review: { prompt: 'Node stream file ra client. Đánh dấu dòng làm upstream còn mở khi người dùng bỏ download.', lines: ['app.get("/download", async (req, res) => {', '  const upstream = await openRemoteStream();', '  upstream.on("error", () => res.destroy());', '  res.on("close", () => {});', '  upstream.pipe(res);', '});'], bugs: [{ line: 4, why: 'Response đóng phải huỷ upstream; callback rỗng giữ socket hoặc file đến khi upstream tự kết thúc.' }], explain: 'Dùng pipeline/cancellation phù hợp và test abort. Nâng LimitNOFILE chỉ trì hoãn leak.' },
    estimate: { prompt: '300 fd nền, limit 1.024. Có 200 request/s, 1% abort để lại một fd upstream. Bỏ qua hai fd/request đang phục vụ, khoảng bao lâu chạm limit?', answer: 362, unit: 'giây', solution: 'Leak = 200 × 1% × 1 = 2 fd/s. (1.024 − 300) / 2 = 362 giây; active demand hai socket/request làm thời gian thực ngắn hơn.' },
    signals: [{ text: 'EMFILE là giới hạn fd của process.', correct: true, why: 'Khác ENFILE là bảng file toàn hệ thống.' }, { text: 'CLOSE_WAIT tăng kéo dài gợi ý thiếu close ở ứng dụng.', correct: true, why: 'Peer đã đóng phía gửi nhưng ứng dụng còn giữ fd.' }, { text: 'Tăng limit làm tốc độ leak về 0.', correct: false, why: 'Không đổi đường cleanup.' }, { text: 'Restart định kỳ chứng minh leak đã hết.', correct: false, why: 'Restart chỉ giải phóng trạng thái cũ.' }],
    references: [{ title: 'getrlimit(2): RLIMIT_NOFILE', url: 'https://man7.org/linux/man-pages/man2/getrlimit.2.html' }, { title: 'Node stream pipeline', url: 'https://nodejs.org/api/stream.html#streampipelinesource-transforms-destination-callback' }],
  },
  {
    id: 'ops-pid-exhaustion', order: 1052, group: 'infra', level: 'Middle',
    title: 'Không tạo được worker dù RAM còn: cạn PID cgroup', short: 'PID exhaustion',
    summary: 'Đọc pids.current, đếm cả thread và giới hạn child process khi job chuyển đổi tài liệu bị treo.',
    context: 'Service OCR spawn một tiến trình cho mỗi trang. File lỗi làm child treo 30 giây; exec trả EAGAIN trong khi CPU và RAM chưa chạm limit.',
    invariant: 'Task demand sau giới hạn ứng dụng nằm trong pids.max để kernel không phải từ chối tạo task; child đồng thời giữ trong ngân sách pool.',
    assumptions: ['Có 60 task nền (thread cũng tính); cơ sở 20 trang/s, child bình thường sống 3 giây.', 'pids.max=256; lỗi làm child sống 30 giây.', 'Pool giới hạn 120 child, deadline 5 giây và queue 40 trang. Mô hình tính demand đồng thời bằng rate × lifetime; số request bị từ chối theo thời gian cần đo riêng, không suy trực tiếp từ số task thiếu.'],
    systems: ['API upload', 'OCR queue', 'Child process', 'pids controller'],
    evidence: [
      { source: 'pids.events', observation: 'Bộ đếm max tăng cùng EAGAIN của fork.', interpretation: 'Kernel từ chối tạo task do trần cgroup, không đồng nghĩa hết RAM.' },
      { source: 'Process tree', observation: 'Hàng trăm OCR child cùng chờ đọc một font bị lỗi.', interpretation: 'Thời gian giữ child tăng làm số đồng thời tăng theo Little.' },
      { source: 'Thread count', observation: 'Runtime đã có 60 task trước khi nhận OCR.', interpretation: 'Ngân sách PID không thể dành toàn bộ 256 cho child.' },
    ], diagnosis: 'Không giới hạn spawn biến độ chậm của một file thành cạn task. Cần timeout, reap child và admission control, không chỉ nâng PID limit.',
    strategies: [
      { name: 'Spawn tự do', mechanism: 'Mỗi trang tạo child ngay với trần 256 task.', tradeoff: 'Đơn giản khi số trang ít; vượt trần sẽ ảnh hưởng cả thao tác quản trị.' },
      { name: 'Pool child và timeout', mechanism: 'Chỉ chạy 120 child, deadline 5 giây, queue 40 và từ chối nhanh khi đầy.', tradeoff: 'Có thể từ chối trang lúc burst; file cần lâu hợp lệ phải chuyển sang job riêng.' },
      { name: 'Chỉ nâng pids.max', mechanism: 'Tăng trần lên 1.024, vẫn cho spawn theo request.', tradeoff: 'Chịu đột biến lớn hơn trong ngắn hạn nhưng tăng RAM, CPU và nguy cơ lặp sự cố.' },
    ], recommended: 1,
    code: shell(['cat /sys/fs/cgroup/pids.current', 'cat /sys/fs/cgroup/pids.max /sys/fs/cgroup/pids.events', 'ps -eLf', 'pstree -p', 'kubectl set env -n docs deployment/ocr OCR_CONCURRENCY=120 OCR_TIMEOUT_SECONDS=5 OCR_QUEUE=40', 'kubectl rollout status -n docs deployment/ocr', 'kubectl logs -n docs deploy/ocr --since=5m', 'kubectl exec -n docs deploy/ocr -- cat /sys/fs/cgroup/pids.current', 'kubectl exec -n docs deploy/ocr -- cat /sys/fs/cgroup/pids.events']),
    runbook: [
      { title: 'Xác minh trần task', note: 'Đếm thread lẫn process; xác nhận EAGAIN đi cùng pids.events.max, tránh chẩn đoán nhầm memory.', code: 'runbook.sh:1-4' },
      { title: 'Giới hạn và reap', note: 'Triển khai pool có deadline, kill child quá hạn rồi Wait/reap; đừng trả token pool trước khi child đã được xử lý.', code: 'runbook.sh:5-6' },
      { title: 'Tiêm file treo', note: 'Kiểm tra số task không tăng quá 180 và có số request bị từ chối đo được.', code: 'runbook.sh:7-9' },
    ], fault: 'Font lỗi giữ child OCR tới 30 giây', rollback: 'Nếu timeout cắt nhiều trang hợp lệ, rollback chính sách timeout, giảm admission và chuyển file nặng sang hàng đợi nền; không bỏ trần concurrency.',
    verification: ['Không còn pids.events.max tăng trong thử nghiệm.', 'Child hết hạn được reap, không tích zombie.', 'Queue đầy trả lỗi rõ ràng và có retry policy phía client.'],
    followUp: 'Thử child bỏ qua SIGTERM: bổ sung grace period rồi SIGKILL và kiểm tra Wait vẫn chạy.',
    assess: ({ strategy, load, fault }) => {
      const rate = 20 * load, hold = fault ? (strategy === 1 ? 5 : 30) : 3;
      const wanted = rate * hold, childDemand = strategy === 1 ? Math.min(120, wanted) : wanted;
      const limit = strategy === 2 ? 1024 : 256, taskDemand = 60 + childDemand;
      const resident = Math.min(taskDemand, limit), excess = Math.max(0, taskDemand - limit);
      return { metrics: [m('Task demand sau giới hạn app', taskDemand, 'task', limit), m('Child demand chưa giới hạn', wanted, 'task'), m('Task thực có thể tạo', resident, 'task', limit), m('Task demand vượt ngân sách', excess, 'task', 0)], invariantHolds: taskDemand <= limit && (strategy !== 1 || childDemand <= 120),
        outcome: 'Nhu cầu là ' + finite(wanted) + ' child trước giới hạn app; task demand sau policy là ' + finite(taskDemand) + ', vượt ngân sách kernel ' + finite(excess) + ' task. Kernel chặn tạo mới, không cho số task thực vượt trần trong mô hình này.' };
    },
    review: { prompt: 'Đánh dấu cấu hình khiến một request upload nhiều trang có thể tạo task không giới hạn.', lines: ['const children = [];', 'for (const page of request.pages) {', '  children.push(spawn("ocr", [page]));', '}', 'for (const child of children) {', '  await waitForExit(child);', '}'], bugs: [{ line: 3, why: 'Spawn toàn bộ trước khi chờ, không có semaphore hoặc giới hạn số child theo ngân sách PID.' }], explain: 'Await ở vòng sau không giới hạn concurrency ở vòng spawn; cần bounded pool và timeout/reap.' },
    estimate: { prompt: '20 trang/s, mỗi child sống 3 giây, 60 task nền. Bỏ qua overhead, cần bao nhiêu task trung bình?', answer: 120, unit: 'task', solution: '20 × 3 + 60 = 120 task. Child treo 30 giây làm demand thành 660 task; pids.max 256 sẽ chặn tạo mới trước khi đạt demand đó.' },
    signals: [{ text: 'pids controller tính cả thread.', correct: true, why: 'Mỗi kernel task tiêu ngân sách.' }, { text: 'EAGAIN luôn có nghĩa là thiếu RAM.', correct: false, why: 'Trần task cũng gây lỗi tạo task.' }, { text: 'Await sau khi đã spawn mọi child tạo được trần concurrency.', correct: false, why: 'Tài nguyên đã được tạo trước await.' }, { text: 'Kill child xong vẫn cần reap để thu mã thoát.', correct: true, why: 'Tránh zombie và giải phóng mục process còn giữ.' }],
    references: [{ title: 'cgroup v2 PID controller', url: 'https://docs.kernel.org/admin-guide/cgroup-v2.html' }, { title: 'fork(2): EAGAIN', url: 'https://man7.org/linux/man-pages/man2/fork.2.html' }],
  },
  {
    id: 'ops-dns-ndots', order: 1053, group: 'infra', level: 'Middle',
    title: 'Một lookup thành tám truy vấn: ndots trong pod', short: 'DNS ndots',
    summary: 'Đếm DNS search expansion thay vì đoán CoreDNS yếu; cân nhắc FQDN tuyệt đối và cache cục bộ.',
    context: 'Checkout trong Kubernetes gọi api.partner.example ở mỗi request. CoreDNS CPU cao dù traffic API chỉ tăng nhẹ; tcpdump thấy nhiều NXDOMAIN trước câu hỏi thật.',
    invariant: 'Tổng truy vấn DNS không vượt công suất resolver đã cấp cho phương án đang chọn và tên nội bộ vẫn phân giải đúng.',
    assumptions: ["Cơ sở 800 lookup/s; mô hình ndots: 5 tạo 8 query/lookup, tính cả A/AAAA và search domain. Resolver có công suất 5.000 query/s, riêng phương án scale được cấp 10.000 query/s.", 'Tên tuyệt đối tạo 2 query/lookup; node cache giả định hit 80%.', 'Tiêm lỗi: cache hit giảm còn 20% do nhiều hostname mới. Không dùng dấu chấm cuối như URL TLS một cách mù quáng.'],
    systems: ['Checkout pod', 'Stub resolver', 'CoreDNS', 'Authoritative DNS'],
    evidence: [
      { source: '/etc/resolv.conf', observation: "search có ba suffix, options ndots: 5.", interpretation: 'Tên có ít hơn năm dấu chấm có thể bị thử với suffix trước.' },
      { source: 'DNS capture', observation: 'api.partner.example.shop.svc.cluster.local trả NXDOMAIN trước truy vấn đúng.', interpretation: 'Độ khuếch đại nằm ở resolver search, không do retry HTTP.' },
      { source: 'CoreDNS metrics', observation: 'QPS xấp xỉ 6.400 khi app có 800 lookup/s.', interpretation: 'Tỉ lệ 8 phù hợp mẫu capture, cần giảm query trên mỗi lookup.' },
    ], diagnosis: 'Tải DNS là lookup × search expansion × cache miss. Scale CoreDNS chỉ nâng trần; nên sửa tên/resolver và giữ đúng namespace cho service nội bộ.',
    strategies: [
      { name: 'Scale resolver', mechanism: 'Tăng công suất resolver lên 10.000 query/s, giữ search expansion.', tradeoff: 'Không phải sửa client; trả thêm CPU và vẫn nhiều query không cần thiết.' },
      { name: 'Resolver theo tên tuyệt đối', mechanism: 'Dùng FQDN tuyệt đối trong DNS lookup, giữ Host/SNI theo hostname chứng chỉ; còn 2 query/lookup.', tradeoff: 'Cần thử thư viện cụ thể, tránh làm hỏng TLS/cookie hoặc tên service ngắn.' },
      { name: 'Node-local cache', mechanism: 'Giữ query pattern nhưng cache phần lớn tên trên node.', tradeoff: 'Giảm QPS khi tên lặp; hostname mới và negative cache vẫn cần theo dõi.' },
    ], recommended: 1,
    code: shell(['kubectl exec -n shop deploy/checkout -- cat /etc/resolv.conf', 'kubectl exec -n shop deploy/checkout -- getent ahosts api.partner.example', 'kubectl logs -n kube-system -l k8s-app=kube-dns --tail=100', 'dig api.partner.example A', 'dig api.partner.example. A', 'dig api.partner.example. AAAA', 'kubectl exec -n shop deploy/checkout -- getent hosts inventory.shop.svc.cluster.local', 'kubectl top pods -n kube-system', 'kubectl logs -n shop deploy/checkout --since=5m']),
    runbook: [
      { title: 'Đếm query thật', note: 'Quan sát bằng DNS debug pod/capture trong staging và lấy query/lookup; không suy mọi libc luôn tạo đúng tám.', code: 'runbook.sh:1-3' },
      { title: 'Thử FQDN ở resolver', note: 'So tên có dấu chấm cuối trong DNS API; HTTP Host/SNI vẫn là tên chứng chỉ đã cấu hình và được kiểm tra.', code: 'runbook.sh:4-6' },
      { title: 'Chạy cả tên nội bộ', note: 'Canary phải kiểm tra service nội bộ, QPS resolver và tỷ lệ lỗi TLS cùng nhau.', code: 'runbook.sh:7-9' },
    ], fault: 'Cache lạnh do tập hostname mới', rollback: 'Nếu tên nội bộ hoặc xác thực hostname lỗi, quay lại cấu hình resolver trước; giữ kết nối HTTP lâu hơn và tăng tạm resolver trong lúc sửa.',
    verification: ['Đo query/lookup trước và sau, không chỉ CPU CoreDNS.', 'TLS vẫn kiểm hostname đúng, không bật insecure.', 'Kiểm tra tên service nội bộ và lookup từ mọi node pool.'],
    followUp: "Thử ndots: 1 chỉ cho một workload và liệt kê tên ngắn nào đổi hành vi; so với cấu hình DNS tường minh.",
    assess: ({ strategy, load, fault }) => {
      const lookups = 800 * load, queriesPer = strategy === 1 ? 2 : 8;
      const miss = strategy === 2 ? (fault ? 0.8 : 0.2) : 1, qps = lookups * queriesPer * miss, cap = strategy === 0 ? 10000 : 5000;
      return { metrics: [m('Lookup ứng dụng', lookups, '/s'), m('Query mỗi lookup', queriesPer, 'query'), m('QPS tới resolver', qps, '/s', cap), m('Cache miss', miss * 100, '%')], invariantHolds: qps <= cap,
        outcome: finite(lookups) + ' lookup/s tạo ' + finite(qps) + ' query/s tới resolver; công suất giả định là ' + cap + ' query/s.' };
    },
    review: { prompt: 'Client HTTPS đang lỗi hostname sau tối ưu DNS. Dòng nào bỏ hẳn cơ chế bảo vệ thay vì sửa Host/SNI?', lines: ['const endpoint = "https://api.partner.example./v1";', 'const agent = new https.Agent({', '  keepAlive: true,', '  rejectUnauthorized: false,', '});', 'await request(endpoint, { agent });'], bugs: [{ line: 4, why: 'Tắt kiểm chứng chỉ để né hostname mismatch cho phép MITM; phải xử lý resolver và Host/SNI đúng.' }], explain: 'Một thay đổi DNS không cho phép bỏ xác thực TLS. Cần kiểm tra thư viện có chuẩn hoá dấu chấm cuối và tên gửi trong SNI không.' },
    estimate: { prompt: '800 lookup/s, mỗi lookup 8 query, cache hit 80%. Bao nhiêu query/s còn tới resolver trung tâm?', answer: 1280, unit: 'query/s', solution: "800 × 8 × (1 − 0,8) = 1.280 query/s." },
    signals: [{ text: 'Search suffix có thể tạo NXDOMAIN trước tên tuyệt đối.', correct: true, why: 'Phụ thuộc ndots và resolver.' }, { text: 'Mọi lookup luôn chỉ là một gói UDP.', correct: false, why: 'A/AAAA, search domain, retry và TCP fallback có thể tạo nhiều gói.' }, { text: 'Cần thử cả tên service ngắn khi đổi ndots.', correct: true, why: 'Thứ tự tìm tên có thể đổi.' }, { text: 'Tắt TLS verify là bước tối ưu DNS hợp lệ.', correct: false, why: 'Làm mất xác thực server.' }],
    references: [{ title: 'Kubernetes DNS debugging', url: 'https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/' }, { title: 'resolv.conf(5): ndots', url: 'https://man7.org/linux/man-pages/man5/resolv.conf.5.html' }],
  },
  {
    id: 'ops-dns-negative-cache', order: 1054, group: 'infra', level: 'Middle',
    title: 'Service đã tạo nhưng vẫn NXDOMAIN: negative cache', short: 'DNS negative cache',
    summary: 'Phân biệt chưa có Endpoint với tên không tồn tại; tính cửa sổ ảnh hưởng của cache phủ định trong rollout.',
    context: 'Client khởi động trước Service mới và nhận NXDOMAIN. Service xuất hiện hai giây sau nhưng một nhóm pod vẫn báo không tìm thấy host thêm nửa phút.',
    invariant: 'Cửa sổ dùng câu trả lời phủ định không vượt ngân sách 10 giây cho client đã sẵn sàng nhận traffic.',
    assumptions: ['Cơ sở 400 request/s và 25% client đã cache NXDOMAIN.', 'Negative TTL đang dùng là 30 giây; mô hình giả định cache vừa được nạp khi Service xuất hiện.', 'Pre-create Service rồi readiness kiểm tra đúng tên giúp không nhận traffic trong cửa sổ; lỗi tiêm làm controller tạo Service trễ 20 giây.'],
    systems: ['Release pipeline', 'Service DNS', 'Client cache', 'Readiness gate'],
    evidence: [
      { source: 'dig trực tiếp', observation: 'Resolver authoritative trả A record, nhưng một số client vẫn báo NXDOMAIN.', interpretation: 'Có cache ở tầng khác, không nên tiếp tục sửa selector.' },
      { source: 'Client startup log', observation: 'Lần lookup đầu diễn ra trước thời điểm Service được tạo.', interpretation: 'Client nạp negative cache trước khi tên tồn tại.' },
      { source: 'EndpointSlice', observation: 'Service có EndpointSlice Ready và curl bằng IP thành công.', interpretation: 'Lớp kết nối và ứng dụng hoạt động; cần xác minh cache theo tên.' },
    ], diagnosis: 'Cache phủ định làm câu trả lời cũ sống qua thời điểm resource đã tồn tại. TTL thấp giảm cửa sổ nhưng pipeline không nên quảng bá client trước dependency được tạo.',
    strategies: [
      { name: 'Retry dày giữ TTL', mechanism: 'Client hỏi lại thường xuyên nhưng resolver vẫn giữ NXDOMAIN 30 giây.', tradeoff: 'Không đổi hạ tầng; retry không vượt được câu trả lời vẫn còn fresh trong cache.' },
      { name: 'Negative TTL 5 giây', mechanism: 'Giảm TTL phủ định trong phạm vi zone cần thiết, giữ thứ tự deploy cũ.', tradeoff: 'Khôi phục sớm hơn, tăng query khi tên thực sự không tồn tại.' },
      { name: 'Tạo tên trước, gate sau', mechanism: 'Tạo Service trước client và dùng readiness/startup kiểm tra tên; client chỉ nhận traffic khi dependency sẵn sàng.', tradeoff: 'Rollout có thể chờ thêm nhưng người dùng không bị đưa vào pod chưa chuẩn bị xong.' },
    ], recommended: 2,
    code: shell(['kubectl get service -n shop inventory', 'kubectl get endpointslices -n shop -l kubernetes.io/service-name=inventory', 'dig inventory.shop.svc.cluster.local A', 'kubectl apply -f inventory-service.yaml', 'kubectl rollout status -n shop deployment/inventory', 'kubectl apply -f checkout-deployment.yaml', 'kubectl get pods -n shop -l app=checkout', 'kubectl logs -n shop deploy/checkout --since=2m', 'dig inventory.shop.svc.cluster.local A']),
    runbook: [
      { title: 'Tách tên và backend', note: 'Đối chiếu DNS từ pod lỗi, Service và EndpointSlice; DNS A của ClusterIP tồn tại không bảo đảm backend ready.', code: 'runbook.sh:1-3' },
      { title: 'Đổi thứ tự release', note: 'Service và dependency trước client; readiness kiểm tra theo hợp đồng, không tạo vòng phụ thuộc liveness.', code: 'runbook.sh:4-6' },
      { title: 'Thử deploy chậm', note: 'Tiêm chậm 20 giây; client có thể Pending/NotReady nhưng không nhận request người dùng rồi lỗi DNS.', code: 'runbook.sh:7-9' },
    ], fault: 'Tạo Service trễ thêm 20 giây', rollback: 'Nếu readiness chờ dependency gây rollout không tiến, dừng rollout, giữ phiên bản cũ sẵn sàng; kiểm tra dependency bắt buộc và bỏ các kiểm tra phụ không cần thiết.',
    verification: ['Dùng pod mới để tránh cache cũ khi xác minh authoritative.', 'Theo dõi NXDOMAIN theo client và zone.', 'Trong diễn tập chậm, pod chưa sẵn sàng không vào EndpointSlice Ready.'],
    followUp: 'Lặp thử nghiệm với cache JVM và Node để xác định TTL thực sự của từng tầng thay vì chỉ đọc cấu hình CoreDNS.',
    assess: ({ strategy, load, fault }) => {
      const rate = 400 * load, delay = fault ? 20 : 0, ttl = strategy === 1 ? 5 : 30;
      const visible = strategy === 2 ? 0 : ttl + delay, affected = rate * 0.25 * visible;
      const startupWait = strategy === 2 ? 2 + delay : 2;
      return { metrics: [m('Lỗi nhìn từ client', visible, 's', 10), m('Request bị ảnh hưởng', affected, 'req', 0), m('Chờ readiness', startupWait, 's'), m('Negative TTL', ttl, 's')], invariantHolds: visible <= 10,
        outcome: " Cửa sổ lỗi cho client đã nhận traffic là " + visible + ' giây; khoảng ' + finite(affected) + ' request thuộc nhóm cache cũ bị ảnh hưởng theo giả định.' };
    },
    review: { prompt: 'Release này công bố client trước khi tên dependency tồn tại. Dòng nào làm readiness không chặn traffic lỗi?', lines: ['spec:', '  containers:', '  - name: checkout', '    image: registry.example/checkout:v3', '    readinessProbe:', '      exec:', '        command: ["sh", "-c", "exit 0"]', '    ports:', '    - containerPort: 8080'], bugs: [{ line: 7, why: 'Readiness luôn thành công, client nhận traffic dù chưa thể thực hiện request cần dependency; cần điều kiện phục vụ được kiểm chứng.' }], explain: 'Không dùng liveness để restart mãi trong lúc chờ Service; giữ pod NotReady và giữ phiên bản cũ phục vụ.' },
    estimate: { prompt: '400 request/s, 25% client giữ NXDOMAIN thêm 30 giây. Giả định rate đều, bao nhiêu request đi vào cửa sổ lỗi?', answer: 3000, unit: 'request', solution: "400 × 0,25 × 30 = 3.000 request. Đây là số bị ảnh hưởng, không phải số query DNS." },
    signals: [{ text: 'NXDOMAIN có thể được cache.', correct: true, why: 'Câu trả lời phủ định cũng có TTL.' }, { text: 'Tạo EndpointSlice sẽ xoá mọi cache JVM ngay.', correct: false, why: 'Cache client không nhận tín hiệu vô hiệu hoá đó.' }, { text: 'Cần phân biệt Service DNS tồn tại với backend Ready.', correct: true, why: 'Đây là hai lớp trạng thái khác nhau.' }, { text: 'Retry mỗi ms bảo đảm vượt negative TTL.', correct: false, why: 'Cache vẫn được phép trả NXDOMAIN cũ trong thời gian hiệu lực.' }],
    references: [{ title: 'CoreDNS cache: denial', url: 'https://coredns.io/plugins/cache/' }, { title: 'Kubernetes startup/readiness probes', url: 'https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/' }],
  },
  {
    id: 'ops-startup-probe-loop', order: 1055, group: 'infra', level: 'Middle',
    title: 'Pod khởi động 75 giây nhưng bị restart ở giây 30', short: 'Startup probe loop',
    summary: 'Tách startup, liveness và readiness; dành ngân sách warm-up mà vẫn phát hiện tiến trình treo sau khi sẵn sàng.',
    context: 'JVM tải rule và làm nóng cache trong 75 giây. Liveness bắt đầu ngay với ba lần lỗi cách nhau 10 giây; rollout không có pod nào lên Ready.',
    invariant: 'Tiến trình được đủ thời gian khởi động, chỉ nhận traffic khi ready và sau startup vẫn có liveness hữu hạn.',
    assumptions: ['Warm-up cơ sở 75 giây; tải tăng làm thời gian tải cache bằng 30 + 45 × tải giây.', 'Tiêm lỗi: kho rule chậm thêm 45 giây, không phải JVM deadlock.', 'Ngân sách xấp xỉ initialDelaySeconds + failureThreshold × periodSeconds: lần lượt 0+3×10=30, 0+36×5=180 và 120+3×10=150 giây. Bỏ qua offset lần probe đầu, timeout probe, termination time và CrashLoopBackOff; số restart chỉ là lý thuyết trong 600 giây.'],
    systems: ['Deployment', 'JVM warm-up', 'Kubelet probes', 'Service traffic'],
    evidence: [
      { source: 'Pod events', observation: 'Liveness probe failed rồi Killing lặp lại, không có OOMKilled.', interpretation: 'Restart do probe trước khi startup hoàn thành.' },
      { source: 'Startup log', observation: 'Rule loading dừng ở 40% mỗi lần restart, chạy local mất 75 giây.', interpretation: 'Không cho tiến trình đủ thời gian làm việc cần thiết.' },
      { source: 'EndpointSlice', observation: 'Không có endpoint Ready cho ReplicaSet mới.', interpretation: 'Nới readiness thành luôn đúng sẽ chuyển lỗi sang người dùng.' },
    ], diagnosis: 'Probe đang dùng cùng một tiêu chuẩn cho ba vòng đời khác nhau. Startup gate cần che giai đoạn warm-up; readiness giữ traffic, liveness giám sát tiến trình sau đó.',
    strategies: [
      { name: 'Liveness 30 giây', mechanism: 'Giữ liveness kiểm cả rule cache ngay từ đầu.', tradeoff: 'Phát hiện sớm nhưng có thể giết mọi lần khởi động hợp lệ.' },
      { name: 'Startup 180 giây', mechanism: 'Startup probe có ngân sách 180 giây, sau đó bật liveness riêng và readiness theo khả năng phục vụ.', tradeoff: 'Cho phép startup chậm; một startup thật sự treo mất lâu hơn mới được restart.' },
        { name: "Chỉ delay liveness 120 s", mechanism: 'Đợi initialDelaySeconds=120 rồi kiểm liveness với failureThreshold=3, periodSeconds=10; tổng ngân sách xấp xỉ 150 giây. Readiness vẫn kiểm tra cache.', tradeoff: 'Dễ thêm vào manifest cũ nhưng cửa sổ cố định không theo thời điểm startup thực sự xong.' },
    ], recommended: 1,
    code: shell(['kubectl describe pod -n rules -l app=engine', 'kubectl logs -n rules deploy/engine --previous', 'kubectl get endpointslices -n rules', 'kubectl apply --dry-run=server -f engine-probes.yaml', 'kubectl apply -f engine-probes.yaml', 'kubectl rollout status -n rules deployment/engine --timeout=240s', 'kubectl get pods -n rules -l app=engine', 'kubectl logs -n rules deploy/engine --since=5m', 'kubectl get events -n rules --sort-by=.lastTimestamp']),
    runbook: [{ title: 'Xác nhận người restart', note: 'Đọc events và log previous; phân biệt probe, OOM và crash.', code: 'runbook.sh:1-3' }, { title: 'Tách ba endpoint', note: 'Manifest mới dùng /startup, /live và /ready theo hợp đồng; thử server dry-run rồi rollout canary.', code: 'runbook.sh:4-6' }, { title: 'Thử startup và runtime', note: 'Tiêm chậm kho rule rồi sau khi Ready mới treo handler; cả hai tình huống cần hành vi khác nhau.', code: 'runbook.sh:7-9' }],
    fault: 'Kho rule kéo dài startup thêm 45 giây', rollback: 'Giữ ReplicaSet cũ phục vụ nếu bản mới chưa Ready. Quay lui manifest khi /live kiểm nhầm phụ thuộc ngoài và làm restart dây chuyền.',
    verification: ['Không còn restart trong startup hợp lệ.', 'Pod chưa load đủ rule không nhận request.', 'Sau startup, deadlock giả được phát hiện theo ngân sách liveness riêng.'],
    followUp: "Đo p99 startup qua 30 lần cold start và chọn ngân sách từ dữ liệu thay vì nhân đại failureThreshold.",
    assess: ({ strategy, load, fault }) => {
      const startup = 30 + 45 * load + (fault ? 45 : 0), budget = [30, 180, 150][strategy];
      const completes = startup <= budget, retries = completes ? 0 : Math.floor(600 / budget);
      return { metrics: [m('Thời gian startup', startup, 's', budget), m('Ngân sách startup', budget, 's'), m('Restart lý thuyết / 10 phút', retries, 'lần', 0), m('Chờ Ready trong cửa sổ', completes ? startup : 600, 's', 180)], invariantHolds: completes,
        outcome: " Startup cần " + finite(startup) + ' giây, ngân sách ' + budget + ' giây; ' + (completes ? 'pod có thể lên Ready.' : 'pod bị restart trước khi hoàn thành trong cửa sổ này.') };
    },
    review: { prompt: 'Đánh dấu probe đưa pod đang khởi động vào vòng restart.', lines: ['containers:', '- name: engine', '  image: registry.example/engine:v4', '  livenessProbe:', '    httpGet: {path: /ready, port: 8080}', '    periodSeconds: 10', '    failureThreshold: 3', '  readinessProbe:', '    httpGet: {path: /ready, port: 8080}'], bugs: [{ line: 5, why: 'Liveness kiểm /ready vốn cần cache warm-up 75 giây, không có startup gate; ngân sách chỉ khoảng 30 giây.' }], explain: "Không đánh dấu readiness là lỗi: nó cần chặn traffic khi cache chưa xong. Sửa lifecycle gate thay vì làm /ready luôn trả 200." },
    estimate: { prompt: 'Startup probe periodSeconds=5, failureThreshold=36. Theo cách ước lượng ngân sách bỏ qua offset lần đầu, có bao nhiêu giây?', answer: 180, unit: 'giây', solution: '5 × 36 = 180 giây; timing thật còn phụ thuộc lần probe đầu và timeout.' },
    signals: [{ text: 'Startup probe thành công rồi liveness mới có hiệu lực.', correct: true, why: 'Startup gate trì hoãn kiểm tra liveness/readiness cho tới thành công.' }, { text: 'Readiness fail mặc định restart container.', correct: false, why: 'Nó loại khỏi traffic, khác liveness.' }, { text: 'Log previous giúp xem lần container trước chết ở đâu.', correct: true, why: 'Container đang chạy mới có thể chưa tới lỗi.' }, { text: "Đặt /ready luôn 200 giải quyết đúng nguyên nhân.", correct: false, why: 'Đưa traffic tới tiến trình chưa phục vụ được.' }],
    references: [{ title: 'Kubernetes probes lifecycle', url: 'https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/' }],
  },
  {
    id: 'ops-hpa-missing-requests', order: 1056, group: 'infra', level: 'Middle',
    title: 'HPA không scale: CPU utilization thiếu mẫu số', short: 'HPA CPU requests',
    summary: 'Đọc HPA conditions, tính desired replicas và phân biệt thiếu requests với thiếu CPU thực sự.',
    context: 'API có HPA target CPU 60%, nhưng deployment quên requests.cpu. Khi tải tăng, current metric là unknown và số replica không đổi dù metrics-server có CPU usage.',
    invariant: 'Replica đủ xử lý tải với CPU trung bình mỗi pod không vượt 60% của request đã đặt, trong maxReplicas cho phép.',
    assumptions: ["Cơ sở 900 request/s, mỗi request cần 2 ms CPU; request mỗi pod đặt 500 m, target 60%.", "Tối đa 12 replica, mỗi replica dùng được 0,3 CPU ở target; replica tối thiểu 3.", "Tiêm lỗi: CPU/request tăng 50%; HPA chỉ nhìn CPU, chưa mô phỏng độ trễ vòng điều khiển."],
    systems: ['API workload', 'CPU metrics', 'HPA controller', 'ReplicaSet'],
    evidence: [
      { source: 'HPA conditions', observation: 'FailedGetResourceMetric: missing request for cpu.', interpretation: 'Utilization cần CPU request làm mẫu số; usage có sẵn chưa đủ.' },
      { source: 'Pod spec', observation: 'Có limits.memory nhưng requests.cpu trống.', interpretation: 'Cần kiểm tất cả container liên quan, kể cả sidecar trong metric Resource.' },
      { source: 'Load profile', observation: "900 request/s dùng tổng 1,8 CPU.", interpretation: "Với target 0,3 CPU/pod, cần ít nhất 6 pod ở trạng thái ổn định." },
    ], diagnosis: 'HPA theo utilization không xác định được metric nếu thiếu request thích hợp. Phải đặt request từ số đo, hoặc dùng metric khác có capacity model rõ.',
    strategies: [
      { name: "Đặt request 500 m và target 60%", mechanism: "Bổ sung request cho workload/container phù hợp, min 3 max 12, tính replica theo CPU demand.", tradeoff: 'Cần node còn CPU request để schedule; chỉ đúng khi CPU là tín hiệu tương quan tải.' },
      { name: "Giữ 3 replica tĩnh", mechanism: 'Tạm cố định ba replica và không dựa vào HPA.', tradeoff: 'Dễ kiểm soát khi metrics hỏng; không theo được mức tải cơ sở của ví dụ.' },
      { name: 'Scale theo RPS/pod', mechanism: "Dùng custom metric target 150 RPS/pod và max 12.", tradeoff: "Ít lệ thuộc requests nhưng khi CPU/request tăng, target RPS cũ không còn bảo vệ CPU." },
    ], recommended: 0,
    code: shell(['kubectl describe hpa -n api search', 'kubectl get deployment -n api search -o yaml', 'kubectl top pods -n api', 'kubectl set resources -n api deployment/search --requests=cpu=500m,memory=256Mi', 'kubectl apply -f search-hpa.yaml', 'kubectl rollout status -n api deployment/search', 'kubectl get hpa -n api search -w', 'kubectl get pods -n api -l app=search', 'kubectl describe hpa -n api search']),
    runbook: [{ title: 'Đọc condition trước', note: 'Xác minh nguồn metric và requests của các container được tính.', code: 'runbook.sh:1-3' }, { title: 'Sửa mẫu số', note: "Canary request 500 m, target 60%, max 12 trong nguồn manifest; kiểm tra quota namespace.", code: 'runbook.sh:4-6' }, { title: 'Tăng tải và CPU cost', note: 'Đo desired/current/ready replicas, chờ vòng điều khiển rồi kiểm tra CPU mỗi pod.', code: 'runbook.sh:7-9' }],
    fault: "Một phiên bản query làm CPU/request tăng 50%", rollback: 'Nếu request mới khiến pod Pending, dừng rollout và bổ sung capacity hoặc giảm admission. Không xoá request để ép scheduler nhét thêm pod.',
    verification: ['HPA condition không còn unknown.', 'Pod mới schedule được và Ready trước khi tính capacity.', 'Thử workload nặng hơn để xem CPU/RPS còn tương quan.'],
    followUp: 'Tính thêm thời gian scale-up và queue tăng trước khi pod Ready; đặt headroom theo burst đo được.',
    assess: ({ strategy, load, fault }) => {
      const rate = 900 * load, cpu = rate * 0.002 * (fault ? 1.5 : 1);
      // Avoid a spurious extra replica from 9.000000000000002 at an exact boundary.
      const desired = strategy === 0 ? Math.ceil(cpu / 0.3 - 1e-9) : strategy === 1 ? 3 : Math.ceil(rate / 150 - 1e-9);
      const replicas = Math.min(12, Math.max(3, desired)), perPod = cpu / replicas;
      return { metrics: [m('Tổng CPU cần', cpu, 'CPU'), m('Replica đang có', replicas, 'pod'), m('CPU mỗi pod', perPod, 'CPU', 0.3), m('Replica mong muốn', desired, 'pod', 12)], invariantHolds: perPod <= 0.3 + 1e-9,
        outcome: " Nhu cầu " + finite(cpu) + ' CPU chia cho ' + replicas + ' pod thành ' + finite(perPod) + " CPU/pod; target là 0,3." };
    },
    review: { prompt: 'HPA dùng Resource CPU utilization. Đánh dấu dòng làm pod thiếu mẫu số CPU request.', lines: ['containers:', '- name: search', '  image: registry.example/search:v2', '  resources:', '    requests: {memory: "256Mi"}', '    limits: {memory: "512Mi"}', '---', 'kind: HorizontalPodAutoscaler', 'apiVersion: autoscaling/v2'], bugs: [{ line: 5, why: 'Requests thiếu cpu trong workload dùng utilization CPU; cần request phù hợp từ số đo, không chỉ memory.' }], explain: 'Memory limit không làm mẫu số cho CPU utilization. Với sidecar cần xem container nào được metric tính.' },
    estimate: { prompt: "900 request/s×2 ms CPU/request, target 0,3 CPU/pod. Cần bao nhiêu pod, bỏ qua min/max và lag?", answer: 6, unit: 'pod', solution: "900×0,002/0,3 =6 pod." },
    signals: [{ text: 'CPU utilization cần request làm mẫu số.', correct: true, why: 'Metric phần trăm được chuẩn hoá theo request.' }, { text: 'Có CPU usage là đủ để mọi HPA utilization hoạt động.', correct: false, why: 'Có thể thiếu request hoặc lỗi metric của container.' }, { text: 'Pod Pending chưa tạo capacity phục vụ.', correct: true, why: 'Chưa chạy và Ready thì không xử lý request.' }, { text: 'RPS target cũ luôn đúng khi CPU/request tăng.', correct: false, why: "Một request đắt hơn làm cùng RPS tiêu nhiều CPU hơn." }],
    references: [{ title: 'Kubernetes HPA algorithm and CPU requests', url: 'https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/' }],
  },
  {
    id: 'ops-rollout-capacity', order: 1057, group: 'infra', level: 'Middle',
    title: 'Rolling update đứng giữa chừng vì không có chỗ cho surge', short: 'Rollout capacity',
    summary: 'Tính công suất lúc rollout, scheduler headroom và đánh đổi maxSurge với maxUnavailable.',
    context: 'Deployment tám pod, cluster vừa đủ tám slot. maxSurge=2, maxUnavailable=0 làm hai pod mới Pending; đội vận hành định xoá pod cũ bằng tay.',
    invariant: 'Trong rollout, công suất sẵn sàng đủ nhận tải và mỗi bước có thể tiến mà không cần xoá cưỡng bức pod.',
    assumptions: ["Mỗi pod đã warm-up phục vụ 120 RPS; cơ sở 800 RPS, 8 pod và 8 slot.", "Một slot dự phòng cho mỗi pod surge; tiêm lỗi làm một pod cũ NotReady.", 'Chỉ tính công suất sau khi health check đúng; không giả định pod mới Ready ngay.'],
    systems: ['Deployment', 'Scheduler slots', 'Old ReplicaSet', 'New ReplicaSet'],
    evidence: [
      { source: 'Scheduler events', observation: 'Insufficient cpu cho hai pod mới.', interpretation: 'Surge cần tài nguyên thực ngoài desired replicas.' },
      { source: 'Deployment strategy', observation: "maxUnavailable 0 và maxSurge 2.", interpretation: "Controller không được giảm pod cũ trước khi pod mới Ready." },
      { source: 'Capacity test', observation: "Bảy pod chịu 840 RPS, sáu pod chỉ 720 RPS.", interpretation: "Nếu giảm quá nhanh sẽ vượt khả năng phục vụ 800 RPS." },
    ], diagnosis: 'Tiến độ rollout cần một đường chuyển trạng thái có tài nguyên. Phải cấp slot surge hoặc cho phép giảm có kiểm soát trong giới hạn tải, không xoá tay để vượt controller.',
    strategies: [
      { name: "Giữ 8 slot, surge 2", mechanism: "Không cấp thêm slot và không cho giảm pod cũ.", tradeoff: 'Giữ capacity đang có nhưng rollout không tiến.' },
      { name: "Unavailable 1, surge 0", mechanism: "Giảm một pod cũ rồi dùng slot trống chạy pod mới.", tradeoff: "Không tốn thêm node; chỉ còn 7 pod, một pod lỗi nữa sẽ thiếu capacity ở tải cơ sở." },
      { name: "Dự phòng 2 slot", mechanism: "Đảm bảo 10 slot trước rollout, surge 2/unavailable 0 và chờ readiness.", tradeoff: "Tốn tài nguyên trong rollout nhưng giữ được headroom cho một pod lỗi." },
    ], recommended: 2,
    code: shell(['kubectl get deployment -n shop catalog -o yaml', 'kubectl get pods -n shop -l app=catalog -o wide', 'kubectl get events -n shop --sort-by=.lastTimestamp', 'kubectl apply -f rollout-capacity.yaml', 'kubectl rollout resume -n shop deployment/catalog', 'kubectl rollout status -n shop deployment/catalog --timeout=300s', 'kubectl get replicasets -n shop -l app=catalog', 'kubectl get pods -n shop -l app=catalog', 'kubectl top nodes']),
    runbook: [{ title: 'Tính trạng thái chuyển tiếp', note: "Đọc strategy, pod Pending và request; xác nhận đủ slot cho surge chứ không chỉ đủ desired.", code: 'runbook.sh:1-3' }, { title: 'Cấp headroom rồi rollout', note: "Thêm capacity đã kiểm chứng trong manifest/node pool trước, sau đó tiếp tục rollout từng bước.", code: 'runbook.sh:4-6' }, { title: "Mất thêm một pod", note: "Theo dõi ready replicas và capacity trong diễn tập, tránh thay cả image lẫn probes cùng lúc.", code: 'runbook.sh:7-9' }],
    fault: 'Một pod cũ NotReady khi rollout', rollback: "Pause rollout nếu ready capacity dưới tải; undo về image trước khi thay đổi tiếp. Nếu cluster hết slot, bổ sung node đã warm-up thay vì xoá pod Ready bằng tay.",
    verification: ['Không có Pending do thiếu CPU trong rollout đề xuất.', "Ready capacity luôn lớn hơn RPS thực.", 'Pod mới chỉ Ready sauwarm-up thật.'], followUp: "Thêm thời gian drain của pod cũ vào mô hình để tính bộ nhớ và slot tạm thời lúc terminate.",
    assess: ({ strategy, load, fault }) => {
      const rate = 800 * load, slots = strategy === 2 ? 10 : 8, surge = strategy === 1 ? 0 : 2;
      const progressing = slots >= 8 + surge || strategy === 1;
      const ready = 8 - (strategy === 1 ? 1 : 0) - (fault ? 1 : 0), cap = ready * 120;
      return { metrics: [m('Pod Ready tối thiểu', ready, 'pod'), m('Capacity khi chuyển', cap, 'RPS', rate, true), m('Slot đã cấp', slots, 'slot', 8 + surge, true), m('Thiếu capacity', Math.max(0, rate - cap), 'RPS', 0)], invariantHolds: progressing && cap >= rate,
        outcome: (progressing ? 'Rollout có đường tiến' : 'Rollout bị chặn vì thiếu slot') + "; ready capacity tối thiểu " + cap + " RPS so với tải " + finite(rate) + " RPS." };
    },
    review: { prompt: "Cluster chỉ có 8 slot và phải hoàn thành rollout mà không mất capacity. Đánh dấu lựa chọn surge đang không có ngân sách tài nguyên.", lines: ['replicas: 8', 'strategy:', '  type: RollingUpdate', '  rollingUpdate:', '    maxUnavailable: 0', '    maxSurge: 2', 'template:', '  spec:', '    terminationGracePeriodSeconds: 30'], bugs: [{ line: 6, why: "Hai surge pod cần hai slot ngoài tám pod cũ; phải cấp headroom hoặc chọn chiến lược khác dựa trên capacity." }], explain: "maxUnavailable 0 hợp với yêu cầu giữ capacity; chính cấu hình surge không đi cùng tài nguyên đã cấp làm rollout đứng." },
    estimate: { prompt: "Tám pod×120 RPS, tắt một pod lúc rollout rồi một pod khác NotReady. Công suất còn bao nhiêu RPS?", answer: 720, unit: 'RPS', solution: "(8−1−1)×120=720 RPS, thấp hơn 800 RPS." },
    signals: [{ text: "Surge pod Pending không làm tăng ready capacity.", correct: true, why: "Pod chưa được schedule/chưa Ready." }, { text: "maxUnavailable 0 tự cấp thêm node.", correct: false, why: 'Controller workload không tạo CPU từ không khí.' }, { text: 'Capacity cần kiểm tra trong trạng thái chuyển tiếp.', correct: true, why: "Trạng thái ổn định trước/sau có thể đủ nhưng lúc giữa thiếu." }, { text: "Xoá pod cũ bằng tay luôn là rollout an toàn.", correct: false, why: "Có thể bỏ qua kế hoạch capacity và drain." }],
    references: [{ title: 'Kubernetes Deployment rolling updates', url: 'https://kubernetes.io/docs/concepts/workloads/controllers/deployment/' }],
  },
  {
    id: 'ops-log-buffer-outage', order: 1058, group: 'infra', level: 'Middle',
    title: 'Backend log ngừng nhận: buffer nằm ở đâu và hết lúc nào?', short: 'Log buffer outage',
    summary: 'Tính tốc độ lấp disk buffer, tách log vận hành khỏi audit bắt buộc và chọn backpressure phù hợp.',
    context: "Log collector vẫn nhận log ứng dụng khi dịch vụ tìm kiếm log mất kết nối. Sau vài phút, pod collector OOM rồi appnode báo DiskPressure.",
    invariant: 'Trong cửa sổ sự cố, audit không bị mất và buffer không vượt phần dung lượng được cấp riêng.',
    assumptions: ["Cơ sở 2.000 event/s, 1 KiB/event; audit chiếm 10%.", "Sự cố backend giả định 300 s, tiêm lỗi kéo dài 900 s; disk dành riêng 512 MiB.", "Phương án lọc giữ toàn bộ audit và 20% phần log vận hành; chưa tính overhead/index nên cần headroom thực tế."],
    systems: ['Ứng dụng', 'Collector', 'Disk buffer', 'Log backend'],
    evidence: [
      { source: 'Collector metrics', observation: "Output retry tăng, input rate không đổi.", interpretation: 'Dữ liệu dồn trong buffer, không phải ứng dụng hết log.' },
      { source: 'Container RSS', observation: 'RSS tăng khi output treo trước khi OOM.', interpretation: "Memory buffer không có trần hoặc overflow sang disk chưa được quản lý." },
      { source: 'Node filesystem', observation: "Buffer và container log cùng nằm trên root disk.", interpretation: "Một lớp quan sát có thể làm cả node mất khả năng vận hành." },
    ], diagnosis: "Không có chính sách buffer hữu hạn khiến sự cố log backend lan sang ứng dụng. Audit cần đường bền vững riêng; log vận hành có thể sampling theo hợp đồng.",
    strategies: [
      { name: 'Buffer mọi log', mechanism: "Đẩy toàn bộ event vào 512 MiB disk buffer trong lúc output ngừng.", tradeoff: "Giữ đầy đủ khi sự cố ngắn; vượt capacity nếu ngừng lâu." },
      { name: 'Audit đủ, log lấy mẫu', mechanism: "Giữ 100% audit và 20% log còn lại, spool disk với quota 512 MiB.", tradeoff: "Mất chi tiết debug có chủ đích, phải ghi rõ mức lấy mẫu và giữ error critical theo policy." },
      { name: 'Drop tất cả khi đầy', mechanism: "Buffer toàn bộ cho tới 512 MiB rồi drop đồng đều phần vượt.", tradeoff: "Bảo vệ disk nhưng có thể mất audit bắt buộc; không đúng hợp đồng hiện tại." },
    ], recommended: 1,
    code: shell(['kubectl logs -n observability deploy/log-agent --since=5m', 'kubectl top pods -n observability', 'kubectl exec -n observability deploy/log-agent -- df -h /buffers', 'kubectl apply --dry-run=server -f collector-buffer-policy.yaml', 'kubectl apply -f collector-buffer-policy.yaml', 'kubectl rollout status -n observability deployment/log-agent', 'kubectl exec -n observability deploy/log-agent -- du -sh /buffers', 'kubectl get events -A --field-selector reason=Evicted', 'kubectl logs -n observability deploy/log-agent --since=10m']),
    runbook: [{ title: "Lập ngân sách buffer", note: "Đo input bytes và output retry, xác định 512 MiB là phần dành riêng chứ không dùng hết root disk.", code: 'runbook.sh:1-3' }, { title: 'Tách policy audit', note: "Canary route audit bền vững và log sampling; đặt quota/bounded buffer trong cấu hình collector.", code: 'runbook.sh:4-6' }, { title: "Ngắt backend rồi nối lại", note: "So đếm audit end-to-end và backlog drain, xác nhận không làm node DiskPressure.", code: 'runbook.sh:7-9' }],
    fault: "Log backend ngừng 900 giây thay vì 300 giây", rollback: "Nếu policy làm rơi audit, dừng canary; route audit sang spool bền vững riêng, chặn producer khi quota sắp hết thay vì drop ngầm.",
    verification: ["Đối soát count/id audit giữa producer và sink.", "Disk buffer có trần và cảnh báo trước đầy.", "Backlog được xả với công suất lớn hơn input khi backend phục hồi."], followUp: "Tính thêm hệ số overhead 1,3 và thời gian xả backlog nếu sink chỉ nhanh gấp 1,5 lần input.",
    assess: ({ strategy, load, fault }) => {
      const rate = 2000 * load, seconds = fault ? 900 : 300, keep = strategy === 1 ? 0.1 + 0.9 * 0.2 : 1;
      const mib = rate * keep * seconds / 1024, overflow = Math.max(0, mib - 512);
      const lostAudit = strategy === 2 ? overflow * 1024 * 0.1 : 0;
      return { metrics: [m('Buffer cần', mib, 'MiB', 512), m('Cửa sổ backend ngừng', seconds, 's'), m('Tỷ lệ giữ log', keep * 100, '%'), m('Audit rơi theo mô hình', lostAudit, 'event', 0)], invariantHolds: mib <= 512 && lostAudit === 0,
        outcome: " Trong " + seconds + " giây cần " + finite(mib) + " MiB buffer; audit rơi theo policy này khoảng " + finite(lostAudit) + " event nếu vượt trần." };
    },
    review: { prompt: "Audit phải giữ đủ. Đánh dấu policy drop làm vi phạm yêu cầu khi backend log lỗi.", lines: ['receivers: [app_logs, audit_logs]', 'buffer:', '  type: filesystem', '  max_mib: 512', 'overflow:', '  policy: drop_oldest', '  applies_to: [app_logs, audit_logs]', 'output: log_backend'], bugs: [{ line: 7, why: "Áp drop_oldest lên audit làm mất bằng chứng bắt buộc; phải tách luồng audit và chính sách khi đầy." }], explain: "Đoạn cấu hình là hợp đồng text của collector trong bài tập; không coi mọi log có mức độ mất chấp nhận như nhau." },
    estimate: { prompt: "2.000 event/s×1 KiB, backend ngừng 300 s. Bỏ qua overhead, buffer cần bao nhiêu MiB?", answer: 585.9375, unit: 'MiB', solution: "2.000×300×1 KiB/1.024=585,9375 MiB; 512 MiB không đủ." },
    signals: [{ text: "Output retry tăng có thể làm buffer lấp đầy.", correct: true, why: "Input vẫn đến nhưng output không xả." }, { text: "Bật filesystem buffer tạo dung lượng vô hạn.", correct: false, why: "Disk và quota đều hữu hạn." }, { text: "Audit có thể cần policy khác debug log.", correct: true, why: "Hợp đồng lưu giữ khác nhau." }, { text: "Drop mọi log đồng đều luôn bảo toàn audit.", correct: false, why: "Audit cũng bị drop." }],
    references: [{ title: 'Fluent Bit buffering and storage', url: 'https://docs.fluentbit.io/manual/administration/buffering-and-storage' }],
  },
  {
    id: 'ops-metrics-cardinality', order: 1059, group: 'infra', level: 'Middle',
    title: 'Prometheus hết RAM vì user_id nằm trong label', short: 'Metrics cardinality',
    summary: "Tính tích số chiều labels, bỏ định danh không giới hạn khỏi metrics và giữ khả năng debug qua logs/traces.",
    context: "Team thêm user_id và raw path vào HTTP metrics để debug một khách. Active series tăng lên hàng triệu, scrape chậm và alert đến muộn.",
    invariant: "Tổng series của metric trong ngân sách 500.000; lỗi toàn API vẫn quan sát được bằng labels có miền giới hạn.",
    assumptions: ["Có 20 pod, 5 method, 10 route-template, 4 status group, 1.000 user đang hoạt động × tải.", "Ước tính 3 KiB RAM/series chỉ là giả định mô hình, không phải định mức Prometheus.", "Lỗi tiêm: rawpath chứa 10 lần giá trị route-template; relabel drop sau ingest không sửa code producer."],
    systems: ['HTTP middleware', 'Label combinations', 'Prometheus TSDB', 'Alert queries'],
    evidence: [
      { source: 'TSDB status', observation: "http_requests_total chiếm phần lớn series và user_id có hàng nghìn giá trị.", interpretation: "Số chiều label nhân với nhau, chứ không chỉ cộng số users." },
      { source: 'Middleware diff', observation: "Route label dùng request.URL.Path thay router template.", interpretation: "Mỗi order ID trong path có thể tạo thêm giá trị." },
      { source: 'Scrape duration', observation: "Scrape p99 sát interval, có target bị timeout.", interpretation: "Hệ giám sát bị ảnh hưởng trước cả khi RAM chạm trần." },
    ], diagnosis: "Định danh từng người dùng phù hợp với log/trace nằm ngoài metrics tổng hợp. Cần miền giá trị label bị chặn và budget series trong review instrumentation.",
    strategies: [
      { name: "Giữ user label, nâng RAM", mechanism: "Giữ nguyên labels; capacity budget cho 8 triệu series.", tradeoff: "Có thể chịu tạm nhưng chi phí tăng theo user và raw path; không phải trần dài hạn." },
      { name: "Route-template, không user", mechanism: "Metric chỉ giữ pod/method/route-template/status group; user id đưa sang trace/log.", tradeoff: "Không query trực tiếp per-user bằng PromQL, nhưng miền label được chặn." },
      { name: "Hash user thành 20 bucket", mechanism: "Giữ phân nhóm người dùng 20 bucket và route-template.", tradeoff: "Chẩn đoán nhóm bị ảnh hưởng, không định danh từng người; vẫn tăng series 20 lần." },
    ], recommended: 1,
    code: shell(['curl -s http://localhost:9090/api/v1/status/tsdb', 'curl -s http://localhost:9090/api/v1/status/runtimeinfo', 'curl -s http://app:8080/metrics', 'promtool check config prometheus.yml', 'kubectl apply -f bounded-metrics-deployment.yaml', 'kubectl rollout status -n api deployment/api', 'curl -s http://app:8080/metrics', 'curl -s http://localhost:9090/api/v1/status/tsdb', 'kubectl logs -n monitoring deploy/prometheus --since=10m']),
    runbook: [{ title: "Tìm label nổ", note: "Đọc top series và label values; tránh query group by user_id khổng lồ trên cụm đang thiếu tài nguyên.", code: 'runbook.sh:1-3' }, { title: "Sửa producer", note: "Dùng route template và bỏ user id; dry check cấu hình rồi canary, sau đó để series cũ hết head retention phù hợp.", code: 'runbook.sh:4-6' }, { title: "Kiểm chất lượng alert", note: "Đo active-series, scrape time và alert tổng; debug một user bằng trace id không bằng label.", code: 'runbook.sh:7-9' }],
    fault: "Rawpath tạo 10 lần giá trị route template", rollback: "Nếu route-normalization gộp sai nhóm lỗi, rollback mapping đó và giữ bỏ user id; không phục hồi một metric vô hạn giá trị trong lúc cụm đang OOM.",
    verification: ["Không còn user id/raw ID trong HTTP metric labels.", "Series mới tăng theo pod/route chứ không theo người dùng.", "Alert request/error rate vẫn đúng với logs đối soát."], followUp: "Đặt budget series cho mỗi metric, thêm histogram buckets và tính lại bộ nhớ.",
    assess: ({ strategy, load, fault }) => {
      const users = Math.ceil(1000 * load), paths = strategy === 0 && fault ? 100 : 10;
      const buckets = strategy === 0 ? users : strategy === 2 ? 20 : 1;
      const series = 20 * 5 * paths * 4 * buckets, ram = series * 3 / 1024;
      return { metrics: [m("Series dự kiến", series, 'series', 500000), m("RAM cho series", ram, 'MiB'), m("Giá trị user/bucket", buckets, 'nhóm'), m("Số route", paths, 'route')], invariantHolds: series <= 500000,
        outcome: " Tích label tạo " + series + " series, ước " + finite(ram) + " MiB theo giả định 3 KiB/series; budget 500.000 series." };
    },
    review: { prompt: "Đánh dấu label có miền giá trị không giới hạn.", lines: ['requests.WithLabelValues(', '  request.Method,', '  router.RouteTemplate(request),', '  request.UserID,', '  statusGroup(response.Status),', ').Inc()'], bugs: [{ line: 4, why: "User id nhân cardinality theo người dùng; đưa sang log/trace và giữ metrics tổng hợp." }], explain: "Method, route template, status group có miền giá trị kiểm soát được; raw user id không có trần hữu ích." },
    estimate: { prompt: "20 pod×5 method×10 route×4 status group, không user id. Có bao nhiêu series?", answer: 4000, unit: 'series', solution: "20×5×10×4=4.000 series, chưa tính histogram buckets." },
    signals: [{ text: "Label combination tạo time series riêng.", correct: true, why: "Số chiều nhân với nhau." }, { text: "User id chỉ thêm một series cho mỗi metric.", correct: false, why: "Mỗi user id kết hợp các label còn lại." }, { text: "Route template giảm cardinality so với raw path.", correct: true, why: "Thay số id bằng mẫu ổn định." }, { text: "Nâng RAM là trần cardinality dài hạn.", correct: false, why: "Miền giá trị vẫn có thể tăng vô hạn." }],
    references: [{ title: 'Prometheus metric and label naming', url: 'https://prometheus.io/docs/practices/naming/' }],
  },
  {
    id: 'ops-image-promotion', order: 1060, group: 'infra', level: 'Middle',
    title: 'Cùng tag v7 nhưng hai pod chạy hai image khác nhau', short: 'Image promotion',
    summary: 'Gắn image với digest và bằng chứng build; phân biệt nội dung bất biến với nguồn build đáng tin.',
    context: 'Tag v7 bị ghi đè sau khi canary đã qua test. Các node pull ở thời điểm khác nhau chạy binary khác nhau dù Deployment vẫn ghi cùng một tag.',
    invariant: 'Mọi pod phục vụ đều chạy đúng digest đã được kiểm tra và xác minh trước khi promote.',
    assumptions: ["Mỗi rollout có 20 pod×tải, làm tròn lên; thời gian xác minh 2 giây/image một lần trong pipeline.", "Tiêm lỗi: tag bị đổi sau khi 10 pod đầu đã pull. Ví dụ dùng image một platform; với manifest index nhiều kiến trúc phải đối chiếu đúng platform digest.", 'Thay digest trong manifest chỉ nhận từ release manifest đã duyệt; chữ ký phải kiểm theo key/identity đã ghim và không chứng minh code không có bug.'],
    systems: ['Build pipeline', 'Registry tag', 'Release manifest', 'Pod imageID'],
    evidence: [
      { source: 'Pod imageID', observation: "Cùng image: v7 nhưng imageID có hai sha256 khác nhau.", interpretation: 'Tag là tên mutable; nội dung thật phải đối chiếu digest.' },
      { source: 'Registry audit', observation: "Tag v7 được push lần thứ hai sau thời điểm duyệt release.", interpretation: 'Artifact chạy production không còn chính là artifact đã test.' },
      { source: 'Promotion job', observation: 'Pipeline đọc tag lại lúc deploy, không dùng digest từ build.', interpretation: 'Có khoảng TOCTOU giữa xác minh và kéo nội dung.' },
    ], diagnosis: 'Hợp đồng release phải nối source/build với digest cụ thể và giữ digest đó xuyên canary/production. Ký nhưng deploy lại bằng tag vẫn có khoảng đổi nội dung.',
    strategies: [
      { name: 'Tag và Always pull', mechanism: "Mỗi pod kéo tagv 7 ở thời điểm khởi động.", tradeoff: 'Dễ dùng nhưng tag bị đổi làm rollout pha trộn nội dung.' },
      { name: 'Verify rồi ghim digest', mechanism: 'Xác minh chữ ký/provenance của digest trong release manifest, rồi dùng chính digest đó để deploy.', tradeoff: 'Cần quản lý key/identity và quy trình promote; registry phải giữ artifact cũ để rollback.' },
      { name: 'Verify tag rồi deploy tag', mechanism: 'Pipeline verify nội dung tag lúc đầu nhưng pod vẫn pull tag về sau.', tradeoff: 'Có kiểm tra nhưng không ràng buộc nội dung đã kiểm với nội dung cuối cùng.' },
    ], recommended: 1,
    code: shell(['IMAGE=registry.example/payments', 'DIGEST=$(cat approved-image-digest.txt)', 'cosign verify --key release.pub "$IMAGE@$DIGEST"', 'kubectl set image -n pay deployment/payments api="$IMAGE@$DIGEST"', 'kubectl rollout status -n pay deployment/payments', 'kubectl get pods -n pay -l app=payments -o json', 'kubectl rollout history -n pay deployment/payments', 'cosign verify --key release.pub "$IMAGE@$DIGEST"', 'kubectl get deployment -n pay payments -o yaml']),
    runbook: [{ title: 'Xác minh digest đã duyệt', note: 'File approved-image-digest.txt do quy trình release cung cấp; kiểm chữ ký cùng identity/key đã ghim, không đọc lại tag để thay digest.', code: 'runbook.sh:1-3' }, { title: 'Deploy đúng nội dung', note: 'Giữ digest đã verify trong manifest/canary; kiểm imageID các pod mới.', code: 'runbook.sh:4-6' }, { title: 'Giữ đường rollback', note: 'Lưu release manifest và artifact cũ, diễn tập rollback bằng digest trước đó.', code: 'runbook.sh:7-9' }],
    fault: "Registry tagv 7 bị ghi đè giữa rollout", rollback: 'Nếu imageID không khớp approved digest, pause rollout và trở về digest tốt đã duyệt. Không sửa trực tiếp tag cũ rồi hy vọng node tự đồng nhất.',
    verification: ['So imageID với approved digest ở mọi pod.', 'Thử ghi đè tag trong registry thử nghiệm; deployment ghim digest không đổi.', 'Chữ ký sai identity hoặc digest sai phải làm promotion thất bại.'],
    followUp: 'Bổ sung attestation về source commit và build recipe; chỉ rõ ai được ký và ai được promote.',
    assess: ({ strategy, load, fault }) => {
      const pods = Math.ceil(20 * load), checked = strategy === 1 ? pods : fault ? Math.min(10, pods) : pods;
      const changed = pods - checked, verifiedCoverage = checked / pods * 100;
      return { metrics: [m('Pod theo release', pods, 'pod'), m('Đúng artifact đã duyệt', verifiedCoverage, '%', 100, true), m('Pod nội dung đổi', changed, 'pod', 0), m('Verify trong pipeline', strategy === 0 ? 0 : 2, 's')], invariantHolds: changed === 0,
        outcome: changed + '/' + pods + " pod có thể kéo nội dung sau khi tag bị đổi; ghim chính digest đã verify loại khoảng TOCTOU trong kịch bản này." };
    },
    review: { prompt: 'Pipeline đã verify digestD. Dòng deploy nào không còn ràng buộc nội dung đã verify?', lines: ['IMAGE=registry.example/api', 'DIGEST=$(cat approved-image-digest.txt)', 'cosign verify --key release.pub "$IMAGE@$DIGEST"', 'kubectl set image deployment/api api="$IMAGE:stable"', 'kubectl rollout status deployment/api', 'kubectl get pods -l app=api -o wide'], bugs: [{ line: 4, why: "Deploy tag stable thay vì IMAGE@DIGEST có thể kéo nội dung khác từ tag bị đổi." }], explain: 'Chữ ký phải áp lên đúng artifact chạy; verify một digest rồi pulltag là hai quyết định khác nhau.' },
    estimate: { prompt: "20 pod, tag đổi sau 10 pod đầu pull. Các pod còn lại đều pull nội dung mới. Bao nhiêu phần trăm pod không phải artifact đã duyệt?", answer: 50, unit: '%', solution: '(20−10)/20×100=50%.' },
    signals: [{ text: 'Digest ràng buộc nội dung image cụ thể.', correct: true, why: 'Đổi nội dung làm digest đổi.' }, { text: "Tag v7 luôn bất biến do tên có số version.", correct: false, why: 'Registry có thể cho ghi đè nếu policy không cấm.' }, { text: 'Verify phải dùng key/identity được tin cậy.', correct: true, why: "Một chữ ký bất kỳ không xác nhận đúng nhà phát hành." }, { text: 'Image có chữ ký chắc chắn không có bug.', correct: false, why: "Chữ ký chứng minh nguồn/nội dung, không chứng minh tính đúng nghiệp vụ." }],
    references: [{ title: 'Kubernetes image digest', url: 'https://kubernetes.io/docs/concepts/containers/images/' }, { title: 'Cosign verifying signatures', url: 'https://docs.sigstore.dev/cosign/verifying/verify/' }],
  },
  {
    id: 'ops-ingress-deadline', order: 1061, group: 'infra', level: 'Middle',
    title: "Proxy timeout 30 s nhưng người dùng chỉ chờ 2 s", short: 'Ingress deadline',
    summary: 'Phân biệt idle/read timeout với deadline toàn request và cắt công việc đã hết giá trị sau khi client bỏ đi.',
    context: "Mobile bỏ request sau 2 giây; ingress vẫn giữ upstream 30 giây và handler tiếp tục gọi ba dependency. Tải tăng từ công việc mà người dùng không còn nhận kết quả.",
    invariant: "Không giữ việc quá deadline 2 giây của người dùng; số upstream đồng thời không vượt 300 trong mô hình.",
    assumptions: ["Cơ sở 200 RPS, handler bình thường 0,8 giây; lỗi làm dependency giữ 8 giây.", "Deadline ứng dụng 1,8 giây để chừa 0,2 giây phản hồi, cancellation lan xuống các dependency hợp tác.", "Phương án deadline có admission cap 300 request đang giữ upstream; đầy thì từ chối ngay, không xếp queue quá deadline. Mỗi request tính một đơn vị đồng thời trong mô hình fluid L=λW; chưa tính số socket của từng nhánh fanout hoặc phân bố latency."],
    systems: ["Mobile 2 s", 'Ingress', 'App deadline', 'Dependency calls'],
    evidence: [
      { source: 'Ingress accesslog', observation: "499 xuất hiện ở 2 giây, upstream còn chạy 8 giây.", interpretation: 'Client đã bỏ nhưng công việc downstream chưa được huỷ.' },
      { source: 'App trace', observation: 'Spans dependency kết thúc sau khi root request đã huỷ.', interpretation: 'Deadline/cancellation không được truyền tiếp.' },
      { source: 'Pool metrics', observation: "In-flight vượt 1.000 trong khi active users không tăng tương ứng.", interpretation: 'Thời gian giữ việc tăng làm số đồng thời phình ra.' },
    ], diagnosis: 'proxy_read_timeout là thời gian im lặng giữa các lần đọc, không nhất thiết là deadline tổng. Cần một deadline gốc, propagation và admission control.',
    strategies: [
        { name: "Deadline 1,8 s và admission 300", mechanism: "Ứng dụng đặt ngân sách 1,8 giây, truyền cancellation xuống driver và chỉ nhận khi còn slot trong cap 300; ingress xử lý client abort đúng.", tradeoff: 'Có thể từ chối tải ngay cả trước deadline; thao tác ghi có kết quả chưa biết vẫn cần idempotency/status query.' },
      { name: "Tăng proxy lên 60 s", mechanism: 'Giữ handler sống tới khi dependency trả lời.', tradeoff: "Hợp cho tác vụ đồng bộ dài có hợp đồng khác, nhưng không phù hợp mobile 2 giây." },
      { name: "Chỉ đặt read timeout 2 s", mechanism: "Proxy cắt kết nối nếu upstream im lặng 2 giây nhưng app không nhận cancellation.", tradeoff: "Bảo vệ socket proxy; app vẫn có thể chạy 8 giây, stream nhỏ giọt còn né được idle timeout." },
    ], recommended: 0,
    code: shell(['kubectl logs -n edge deploy/ingress --since=5m', 'kubectl logs -n api deploy/orders --since=5m', 'kubectl get configmap -n edge ingress -o yaml', 'kubectl set env -n api deployment/orders REQUEST_DEADLINE_MS=1800 MAX_UPSTREAM_INFLIGHT=300', 'kubectl apply -f ingress-timeouts.yaml', 'kubectl rollout status -n api deployment/orders', 'curl --max-time 2 -i https://api.example.test/orders/status', 'kubectl logs -n api deploy/orders --since=2m', 'kubectl top pods -n api']),
      runbook: [{ title: 'Vẽ timeline timeout', note: "Gắn request ID vào ingress/app/dependency để tìm việc tiếp tục sau 499.", code: 'runbook.sh:1-3' }, { title: 'Deadline và admission', note: 'Code phải đọc cấu hình, lấy slot nguyên tử trước xử lý và từ chối khi đầy; deadline/cancellation dùng API thật của driver, không chỉ đặt biến môi trường.', code: 'runbook.sh:4-6' }, { title: 'Huỷ có kiểm chứng', note: "Client abort rồi xác nhận in-flight giảm và không vượt 300; đo cả request bị từ chối sớm. Thao tác ghi phải có state machine/idempotency riêng.", code: 'runbook.sh:7-9' }],
    fault: "Dependency giữ 8 giây khi mobile chỉ chờ 2 giây", rollback: "Nếu deadline làm tác vụ hợp lệ thất bại nhiều, giữ giới hạn đồng thời và chuyển sang 202+job status cho nghiệp vụ dài; không chỉ tăng timeout mọi tầng.",
    verification: ['Span downstream nhận cancellation hoặc timeout còn lại.', "Request đã abort không tiếp tục giữ pool vô hạn.", 'Payment timeout được đối soát thay vì retry key mới.'], followUp: "Thử dependency gửi 1 byte mỗi giây để thấy idle timeout khác deadline tổng.",
    assess: ({ strategy, load, fault }) => {
      const rate = 200 * load, work = fault ? 8 : 0.8, held = strategy === 0 ? Math.min(work, 1.8) : work;
      const admitted = strategy === 0 ? Math.min(rate, 300 / held) : rate;
      const inFlight = admitted * held, wasted = Math.max(0, held - 2) * admitted, rejected = rate - admitted;
      return { metrics: [m('Giữ việc mỗi request', held, 's', 2), m('Request giữ upstream', inFlight, 'việc', 300), m('CPU/I/O sau client', wasted, 'việc-s/s', 0), m('Từ chối sớm do đầy slot', rejected, 'RPS')], invariantHolds: held <= 2 && inFlight <= 300,
        outcome: 'Từ ' + finite(rate) + ' RPS, nhận ' + finite(admitted) + ' và từ chối sớm ' + finite(rejected) + ' RPS. Giữ mỗi request ' + finite(held) + ' giây tạo ' + finite(inFlight) + ' việc đồng thời; phần sau deadline client là ' + finite(wasted) + ' việc-giây mỗi giây.' };
    },
    review: { prompt: "Mobile có deadline 2 giây. Đánh dấu dòng cố ý tiếp tục upstream dù client đã bỏ, khi handler không có hợp đồng job nền.", lines: ['location /api/ {', '  proxy_pass http://orders;', '  proxy_read_timeout 30s;', '  proxy_ignore_client_abort on;', '  proxy_http_version 1.1;', '}'], bugs: [{ line: 4, why: "Tiếp tục upstream khi client abort mà không có job contract hoặc deadline app làm giữ việc không còn giá trị." }], explain: "Không coi 30 s read timeout tự nó là deadline tổng; cancellation và tính idempotent của thao tác ghi vẫn phải xử lý ở app." },
    estimate: { prompt: "200 RPS, mỗi upstream giữ 8 giây. Theo Little, có bao nhiêu upstream đồng thời ở trạng thái ổn định?", answer: 1600, unit: 'việc', solution: "L=λW=200×8=1.600 việc." },
    signals: [{ text: "Read timeout có thể là idle giữa hai lần đọc.", correct: true, why: "Nginx định nghĩa proxy_read_timeout như vậy." }, { text: "Client abort chứng minh payment chưa được xử lý.", correct: false, why: "Server hoặc PSP có thể đã thực hiện." }, { text: 'Cancellation cần được driver downstream hỗ trợ.', correct: true, why: "Đóng socket proxy không luôn dừng công việc DB." }, { text: "Tăng timeout mọi tầng luôn giảm tải.", correct: false, why: "Thời gian giữ việc tăng có thể làm pool cạn." }],
    references: [{ title: 'nginx proxy timeouts and client abort', url: 'https://nginx.org/en/docs/http/ngx_http_proxy_module.html' }],
  },
  {
    id: 'ops-snat-exhaustion', order: 1062, group: 'infra', level: 'Senior',
    title: 'Scale thêm pod nhưng gọi đối tác càng timeout: cạn SNAT', short: 'SNAT exhaustion',
    summary: 'Tính occupancy cổng NAT theo đích, giảm churn bằng pool và cân nhắc thêm địa chỉ egress.',
    context: "50 pod cùng gọi một IP: 443 của đối tác qua một NAT gateway. Kết nối DB nội bộ bình thường, chỉ API đối tác timeout khi mở kết nối mới.",
    invariant: "Số mapping tới cùng đích trên mỗi IPv4 NAT không vượt ngân sách 55.000; công suất xử lý request cần kiểm riêng bằng load test.",
    assumptions: ["Cơ sở 1.000 kết nối mới/s, mapping tồn tại hiệu dụng 60 giây do workload đo được, không khẳng định đây là timeout NAT mặc định.", "Một IPv4 có budget 55.000 connection tới cùng IP: port: protocol theo nhà cung cấp trong ví dụ.", "Pool tái dùng giảm tốc độ kết nối mới 90%; lỗi đối tác làm thời gian mapping tăng lên 120 giây. Thêm IPv4 phân bổ đều được giả định."],
    systems: ['Pod HTTP clients', 'Connection pools', 'NAT mapping', "Partner IP: 443"],
    evidence: [
      { source: 'NAT metrics', observation: 'ErrorPortAllocation tăng, trong khi bandwidth chưa chạm trần.', interpretation: 'Tài nguyên hết là mapping/cổng cho đích hot, không phải băng thông.' },
      { source: 'Client connection logs', observation: "Mỗi request tạo một TCP/TLS session mới.", interpretation: 'Không tái dùng kết nối làm churn và occupancy tăng mạnh.' },
      { source: 'Destination histogram', observation: "95% egress tới cùng một IP: 443.", interpretation: "Ngân sách theo unique destination là phần cần tính, không chia trung bình cho toàn Internet." },
    ], diagnosis: "Scale pod làm tăng thêm client nhưng không tăng tài nguyên egress. Giảm kết nối mới, giới hạn concurrency và đo NAT theo đích; tăng IP là phương án capacity có chi phí.",
    strategies: [
      { name: "Một IP, không pool", mechanism: "Tiếp tục mở một connection cho mỗi request qua một IPv4.", tradeoff: "Dễ vận hành nhưng occupancy tăng theoλ×thời gian mapping." },
      { name: "Pool có giới hạn", mechanism: "Giữ một IPv4, giảm 90% kết nối mới bằng keepalive/pool, đặt timeout và concurrency.", tradeoff: "Cần phối hợp idle timeout với LB/đối tác, tránh giữ pool đã chết." },
      { name: 'HaiIPv4 egress', mechanism: "Dùng hai IPv4 và phân bổ đều new connections, giữ churn cũ.", tradeoff: "Tăng budget mapping, tăng chi phí và allowlist đối tác; vẫn cần pool về dài hạn." },
    ], recommended: 1,
    code: shell(['ss -tn dst 203.0.113.20:443', 'ss -tan state time-wait dst 203.0.113.20:443', 'sysctl net.ipv4.ip_local_port_range', 'kubectl set env -n shop deployment/partner-client HTTP_KEEPALIVE=true HTTP_MAX_CONNECTIONS=200', 'kubectl rollout status -n shop deployment/partner-client', 'kubectl logs -n shop deploy/partner-client --since=5m', 'ss -tn dst 203.0.113.20:443', 'kubectl top pods -n shop', 'kubectl logs -n shop deploy/partner-client --since=10m']),
    runbook: [{ title: "Tách cạn cổng app và NAT", note: "So EADDRNOTAVAIL/cổng local với NAT ErrorPortAllocation; thu thập mapping lifetime theo đích.", code: 'runbook.sh:1-3' }, { title: "Giảm churn", note: "App cần đọc cấu hình pool; canary và giới hạn concurrency, kiểm tra response body trả đủ về pool.", code: 'runbook.sh:4-6' }, { title: "Đo lại ngân sách", note: "Đối chiếu new connection/s, occupancy NAT và request success khi đối tác chậm.", code: 'runbook.sh:7-9' }],
    fault: "Mapping đến đối tác giữ 120 giây thay vì 60 giây", rollback: "Nếu pool tái dùng socket cũ gây reset, giảm idle timeout và drain pool; không tắt idempotency hoặc retry vô hạn để che timeout.",
    verification: ["ErrorPortAllocation về 0 trong cửa sổ thử.", "New connection rate giảm nhưng RPS nghiệp vụ giữ được.", "Kiểm tra allowlist khi thêm IP, đồng thời thử fault đối tác chậm."], followUp: "Tính budget khi đối tác có bốn IP DNS và traffic không phân bổ đều; dùng IP nóng nhất thay trung bình.",
    assess: ({ strategy, load, fault }) => {
      const fresh = 1000 * load * (strategy === 1 ? 0.1 : 1), lifetime = fault ? 120 : 60, ips = strategy === 2 ? 2 : 1;
      const mappings = fresh * lifetime, perIP = mappings / ips, excess = Math.max(0, perIP - 55000);
      return { metrics: [m("Kết nối mới", fresh, '/s'), m("Mapping mỗi IPv4", perIP, 'mapping', 55000), m("IPv4 egress", ips, 'IP'), m("Vượt budget mỗi IP", excess, 'mapping', 0)], invariantHolds: excess === 0,
        outcome: finite(fresh) + " connection mới/s×" + lifetime + " giây÷" + ips + " IP=" + finite(perIP) + " mapping mỗi IP; so 55.000 budget." };
    },
    review: { prompt: "Đánh dấu dòng phá khả năng tái dùng connection trong HTTP client hot path.", lines: ['async function callPartner(body) {', '  const agent = new https.Agent({ keepAlive: false });', '  const response = await send(body, { agent, timeout: 1800 });', '  const result = await readAll(response);', '  return result;', '}'], bugs: [{ line: 2, why: "Tạo agent không keepalive ở mỗi lần gọi làm churn TCP/TLS và mapping NAT; cần client/pool dùng chung có giới hạn." }], explain: "NAT capacity không tăng theo số pod; pool giảm số kết nối mới nhưng vẫn phải đọc body và xử lý idle timeout." },
    estimate: { prompt: "1.000 connection mới/s, mapping 60 s, một IPv4. Cần bao nhiêu mapping ở trạng thái ổn định?", answer: 60000, unit: 'mapping', solution: "1.000×60=60.000, vượt budget 55.000 của ví dụ." },
    signals: [{ text: "Budget mapping phụ thuộc đích IP: port: protocol.", correct: true, why: "Một đích hot có thể cạn trước toàn cụm." }, { text: "Scale thêm pod tự thêm IP egress.", correct: false, why: "NAT egress có thể vẫn dùng một IP." }, { text: "Pool có thể giảm new connection rate.", correct: true, why: "Nhiều request dùng cùng TCP/TLS session." }, { text: "Bandwidth thấp chứng minh NAT không thể cạn.", correct: false, why: "Mapping/cổng là tài nguyên riêng." }],
    references: [{ title: 'AWS NAT connection limits per unique destination', url: 'https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html' }],
  },
  {
    id: 'ops-conntrack-table', order: 1063, group: 'infra', level: 'Senior',
    title: 'Node drop SYN ngẫu nhiên: bảng conntrack đầy', short: 'Conntrack capacity',
    summary: "Tính flow occupancy, RAM kernel và chi phí nâng conntrack; không xoá conntrack toàn node như một thói quen.",
    context: "Một node Kubernetes nhận lượng UDP metrics rất lớn và HTTP connection ngắn. dmesg báo nf_conntrack: table full; pod vẫn CPU thấp nhưng request mới rơi ngẫu nhiên.",
    invariant: "Conntrack occupancy không vượt trần đã cấp và RAM ước tính của bảng nằm dưới 128 MiB.",
    assumptions: ["Có 40.000 flow nền, cơ sở 5.000 flow mới/s, sống hiệu dụng 30 giây.", "Trần ban đầu 131.072 entries; ước 512 byte/entry chỉ là giả định, phải đo slab bộ nhớ thật.", "Tiêm lỗi: thay đổi cấu hình timeout và traffic khiến lifetime hiệu dụng đo được tăng lên 60 giây. Conntrack phụ thuộc packet/state/sysctl, không suy từ việc ứng dụng đọc UDP. Gom metrics giảm flow rate 70%."],
    systems: ['Pod traffic', 'Node netfilter', 'Conntrack table', 'Remote collector'],
    evidence: [
      { source: 'Kernel log', observation: "table full, dropping packet trùng thời điểm SYN timeout.", interpretation: "Kernel node bỏ gói trước ứng dụng; tăng thread handler không sửa được." },
      { source: 'Conntrack count', observation: "Count gần 131.072, max 131.072.", interpretation: "Cần ngân sách flow theo lifetime và rate, không chỉ đếm socket ESTABLISHED." },
      { source: 'Flow sample', observation: "UDP metric nguồn cổng mới chiếm phần lớn entries.", interpretation: "Có thể giảm flow churn bằng batch/reuse thay vì nâng trần mãi." },
    ], diagnosis: "Flow theo dõi còn sống sau khi app đã xong; tốc độ tạo flow nhân với lifetime lấp đầy bảng. Nâng trần cần tính RAM/buckets và giảm churn nguồn.",
    strategies: [
      { name: "Giữ trần và traffic", mechanism: "Giữ 131.072 entry, không thay flow pattern.", tradeoff: "Không tốn thêm bộ nhớ nhưng dễ drop khi burst." },
      { name: "Chỉ nâng trần 262.144", mechanism: "Cho phép 262.144 entry, giữ rate flow 5.000/s.", tradeoff: "Mua tạm headroom nhưng fault lifetime 60 s vẫn có thể vượt; đánh giá RAM kernel." },
      { name: "Gom flow và trần 262.144", mechanism: "Batch/reuse UDP socket giảm 70% flow mới, rồi cấp trần có budget RAM.", tradeoff: "Thay client metrics và có độ trễ batch; không được drop audit traffic bừa bãi." },
    ], recommended: 2,
    code: shell(['sysctl net.netfilter.nf_conntrack_count net.netfilter.nf_conntrack_max', 'sudo conntrack -S', 'sudo dmesg | tail -n 100', 'sudo sysctl -w net.netfilter.nf_conntrack_max=262144', 'kubectl apply -f metrics-batching.yaml', 'kubectl rollout status -n app deployment/worker', 'sysctl net.netfilter.nf_conntrack_count', 'sudo conntrack -S', 'sudo slabtop -o']),
    runbook: [{ title: "Định vị drop trên node", note: "Lấy count/max, insertfailed/drop và flow mẫu trên node canary; đừng dump bảng lớn liên tục trên node bận.", code: 'runbook.sh:1-3' }, { title: "Giảm churn rồi cấp trần", note: "Đo RAM thật, triển khai batch/reuse socket và cấu hình sysctl bền vững trên node pool; không xả conntrack toàn node.", code: 'runbook.sh:4-6' }, { title: "Thử lifetime tăng", note: "Đo occupancy, slab memory và drop counter trong sự cố 60 s lifetime.", code: 'runbook.sh:7-9' }],
    fault: "UDP flow giữ 60 giây thay 30 giây", rollback: "Nếu nâng trần làm memory node căng, dừng tăng thêm, giảm flow nguồn và chuyển traffic từng node; không giảm max đột ngột khi bảng đang cao.",
    verification: ["Insert failed/drop không tăng ở load đã chốt.", "Slab memory có headroom được đo.", "Không reset các kết nối đang hoạt động khi thay policy."], followUp: "Thêm DNS UDP vào 40.000 flow nền và kiểm tra pod có request RPS thấp nhưng DNS churn cao.",
    assess: ({ strategy, load, fault }) => {
      const rate = 5000 * load * (strategy === 2 ? 0.3 : 1), life = fault ? 60 : 30;
      const entries = 40000 + rate * life, max = strategy === 0 ? 131072 : 262144, ram = entries * 512 / 1048576;
      return { metrics: [m("Flow được theo dõi", entries, 'entry', max), m("RAM ước tính", ram, 'MiB', 128), m("Flow mới", rate, '/s'), m("Trần conntrack", max, 'entry')], invariantHolds: entries <= max && ram <= 128,
        outcome: "40.000 flow nền+" + finite(rate) + '/s×' + life + " s=" + finite(entries) + " entries, ước " + finite(ram) + " MiB." };
    },
    review: { prompt: "Node đang phục vụ payments. Đánh dấu lệnh phá trạng thái mọi flow đang theo dõi.", lines: ['sysctl net.netfilter.nf_conntrack_count', 'sysctl net.netfilter.nf_conntrack_max', 'conntrack -S', 'conntrack -F', 'dmesg | tail -n 20', 'ss -s'], bugs: [{ line: 4, why: "Flush mọi entry có thể phá các luồng NAT/firewall đang chạy; không phải sửa ít ảnh hưởng cho capacity." }], explain: "Tìm rate gây churn và cấp trần có budget; thay đổi nhỏ trên node canary trước khi mở rộng." },
    estimate: { prompt: "40.000 flow nền+5.000 flow/s×30 s. Cần bao nhiêu entries?", answer: 190000, unit: 'entry', solution: "40.000+150.000=190.000 entries, vượt 131.072." },
    signals: [{ text: "UDP cũng có thể chiếm conntrack entry.", correct: true, why: "Conntrack không chỉ dành cho TCP." }, { text: "Count ESTABLISHED bằng tổng conntrack.", correct: false, why: "Còn nhiều giao thức và trạng thái khác." }, { text: "Nâng max cần tính bộ nhớ kernel.", correct: true, why: "Mỗi entry và hash structure đều tốn bộ nhớ." }, { text: "Flush conntrack không ảnh hưởng kết nối đang chạy.", correct: false, why: "Có thể làm NAT/firewall mất trạng thái." }],
    references: [{ title: 'Linux nf_conntrack sysctls', url: 'https://docs.kernel.org/networking/nf_conntrack-sysctl.html' }],
  },
  {
    id: 'ops-ca-rotation', order: 1064, group: 'infra', level: 'Senior',
    title: 'Đổi CA nội bộ mà một nửa service báo unknown_ca', short: 'CA rotation',
    summary: 'Lập thứ tự mở rộng trust, cấp certificate mới và loại CA cũ; kiểm tra kết nối mới thay vì chỉ nhìn pool đang mở.',
    context: 'Đội nền tảng thay root CA của mesh. Server mới trình certificate do CA mới ký nhưng một nửa client chỉ tin CA cũ; các kết nối HTTP/2 cũ che lỗi cho tới khi deploy.',
    invariant: 'Mọi certificate đang được phục vụ đều có đường tin cậy tại tất cả client được phép gọi, kể cả khi mở kết nối mới.',
    assumptions: ["Có 100 client instance×tải, làm tròn lên; 50% chưa cập nhật trust nếu đổi một lượt.", "Cửa sổ chồng lấn dự kiến 30 phút, certificate cũ còn hạn 60 phút.", "Nhóm rollout trust hoàn tất sau 10 phút bình thường, hoặc sau 45 phút tính từ lúc bắt đầu khi tiêm lỗi; certificate và key được thay nguyên tử tại workload."],
    systems: ['Trust bundle', 'CA issuer', 'Server certificate', 'Client pools'],
    evidence: [
      { source: 'TLS error histogram', observation: 'unknown_ca chỉ ở các client chưa restart.', interpretation: 'Trust store của tiến trình chưa nhận CA mới; Secret đã cập nhật chưa đủ.' },
      { source: 'New connection test', observation: 'Pool cũ chạy được, mở kết nối mới thì thất bại.', interpretation: 'Kết nối sống lâu che lỗi rotation.' },
      { source: 'Certificate inventory', observation: 'Một nhóm còn trình leaf do CA cũ ký.', interpretation: 'Loại CA cũ sớm sẽ cắt chiều gọi ngược của nhóm này.' },
    ], diagnosis: 'Rotation là chuyển tiếp giữa hai tập trust/certificate. Mở rộng trust trước, xác nhận tải lại trong runtime, rồi đổi leaf; chỉ loại CA cũ khi không còn leaf cũ và đủ bằng chứng.',
    strategies: [
      { name: 'Đổi issuer và trust cùng lúc', mechanism: 'Server trình CA mới trước khi toàn bộ client đã tải trust mới.', tradeoff: 'Nhanh trên giấy nhưng có cửa sổ không tương thích.' },
      { name: 'Trust kép và gate hoàn tất', mechanism: "Client tin cả hai CA, đợi xác nhận 100% mới chuyển leaf, rồi đợi không còn leaf cũ trước khi thu hẹp trust.", tradeoff: 'Chuyển đổi lâu hơn; cần telemetry về CA thực dùng và kế hoạch xử lý nhóm chậm.' },
      { name: "Chồng lấn cố định 30 phút", mechanism: "Thêm hai CA nhưng xoá CA cũ sau timer 30 phút bất kể tiến độ.", tradeoff: 'Tự động đơn giản, chỉ an toàn nếu mọi nhóm hoàn tất trong cửa sổ đã chứng minh.' },
    ], recommended: 1,
    code: shell(['openssl x509 -in server.crt -noout -issuer -dates', 'openssl verify -CAfile old-plus-new-ca.pem server.crt', 'kubectl get pods -A -l uses-internal-tls=true', 'kubectl apply -f dual-trust-bundle.yaml', 'kubectl rollout status -n mesh deployment/client-canary', 'openssl s_client -connect service.example.test:8443 -servername service.example.test -CAfile old-plus-new-ca.pem -verify_return_error </dev/null', 'kubectl apply -f new-issuer-leaves.yaml', 'kubectl logs -n mesh deploy/client-canary --since=10m', 'openssl verify -CAfile new-ca.pem server-new.crt']),
    runbook: [{ title: 'Lập inventory', note: 'Ghi issuer, hạn leaf và khả năng reload trust của từng runtime; không đọc private key ra log.', code: 'runbook.sh:1-3' }, { title: 'Mở rộng trust trước', note: 'Triển khai bundle kép, buộc canary mở kết nối mới và đợi bằng chứng tất cả nhóm đã reload.', code: 'runbook.sh:4-6' }, { title: 'Đổi leaf rồi thu hẹp trust', note: 'Chuyển issuer/leaf, đo lỗi handshake mới; chỉ thu hồi trust cũ sau gate đã thống nhất.', code: 'runbook.sh:7-9' }],
    fault: "Một nhóm client chậm cập nhật trust 45 phút", rollback: 'Giữ bundle kép trong giới hạn certificate còn hợp lệ; quay lại leaf cũ còn hạn nếu có lỗi. Nếu CA bị lộ, dùng quy trình sự cố khác thay vì kéo dài trust vô điều kiện.',
    verification: ['Mở mới kết nối từ mọi nhóm client, không chỉ tái dùng pool.', 'Đối chiếu issuer đang phục vụ với bundle runtime đã tải.', 'Cảnh báo expiry và nhóm chưa hoàn tất trước mốc an toàn.'], followUp: 'Thiết kế rotation khẩn cấp khi CA cũ bị lộ: xác định khác biệt giữa khả năng tương thích và mục tiêu loại bỏ trust.',
    assess: ({ strategy, load, fault }) => {
      const clients = Math.ceil(100 * load), lag = fault ? 45 : 10, overlap = strategy === 1 ? lag + 5 : strategy === 2 ? 30 : 0;
      const failed = overlap >= lag ? 0 : Math.ceil(clients * 0.5), oldExpiry = 60, safe = failed === 0 && overlap < oldExpiry;
      return { metrics: [m('Client handshake lỗi', failed, 'instance', 0), m('Thời gian nhóm chậm', lag, 'phút'), m('Cửa sổ trust kép', overlap, 'phút', oldExpiry - 1), m('Certificate cũ còn hạn', oldExpiry, 'phút')], invariantHolds: safe,
        outcome: " Nhóm chậm cần " + lag + " phút; trust kép " + overlap + " phút để lại " + failed + " client không tương thích theo mô hình." };
    },
    review: { prompt: 'Rotation chưa hoàn tất, một số client còn leaf cũ. Dòng nào thu hẹp trust quá sớm?', lines: ['steps:', '  - distribute: old-plus-new-ca.pem', '  - wait_for: trust_reload_ack', '  - issue_leaf: new-ca', '  - wait_minutes: 5', '  - remove_trust: old-ca', '  - check: remaining_leaf_issuers'], bugs: [{ line: 6, why: 'Xoá CA cũ trước khi kiểm tra không còn leaf cũ đang dùng sẽ làm nhóm chậm không được tin cậy.' }], explain: 'Timer không thay cho gate inventory. Phải kiểm tra leaf/trust runtime và kết nối mới trước khi thu hẹp.' },
    estimate: { prompt: "Certificate cũ còn 60 phút; nhóm chậm 45 phút; cần 5 phút xác minh cuối. Còn bao nhiêu phút headroom?", answer: 10, unit: 'phút', solution: "60−45−5=10 phút; cần cảnh báo nếu nhóm chậm hơn giả định." },
    signals: [{ text: 'Pool đang mở có thể che lỗi trust mới.', correct: true, why: 'Không phải mỗi request đều có handshake.' }, { text: 'Secret cập nhật chứng minh mọi runtime đã reload.', correct: false, why: 'Ứng dụng có thể chỉ đọc file lúc khởi động.' }, { text: 'Trust kép cần thời hạn và gate loại bỏ.', correct: true, why: 'Không nên giữ CA cũ không cần thiết mãi.' }, { text: 'Tắt verify là bước rotation an toàn.', correct: false, why: 'Làm mất xác thực danh tính server.' }],
    references: [{ title: 'Kubernetes managing TLS certificates', url: 'https://kubernetes.io/docs/tasks/tls/managing-tls-in-a-cluster/' }, { title: 'OpenSSL verify', url: 'https://docs.openssl.org/master/man1/openssl-verify/' }],
  },
  {
    id: 'ops-pdb-drain', order: 1065, group: 'infra', level: 'Senior',
    title: "Nâng cấp node bị chặn bởi PDB minAvailable 100%", short: 'PDB and drain',
    summary: 'Lập ngân sách voluntary disruption từ công suất thực; PDB không tạo replica và không ngăn node chết bất ngờ.',
    context: "Một API có 6 replica, PDB minAvailable 100%. Cluster upgrade drain mãi không xong; đề xuất dùng disable-eviction để ép tiếp.",
    invariant: 'Có ít nhất một eviction được PDB cho phép và phần Ready còn lại đủ phục vụ tải; khi lỗi đã tiêu hết disruption budget phải chờ khôi phục.',
    assumptions: ["Có 6 pod, mỗi pod xử lý 200 RPS, tải cơ sở 700 RPS.", "Đề xuất maxUnavailable 1; phương án thêm 2 pod có tổng 8 pod.", 'Tiêm lỗi: một pod không thuộc lần drain đã NotReady. Trong ví dụ capacity node đủ cho pod thay thế.'],
    systems: ['Node upgrade', 'Eviction API', 'PodDisruptionBudget', 'Ready endpoints'],
    evidence: [
      { source: 'Drain output', observation: 'Cannot evict pod as it would violate disruption budget.', interpretation: 'Eviction API đang làm đúng policy, không phải kubectl mất kết nối.' },
      { source: 'PDB status', observation: "disruptionsAllowed=0 dù cả 6 pod healthy.", interpretation: "minAvailable 100% không chừa ngân sách voluntary disruption." },
      { source: 'Capacity test', observation: "Bốn pod phục vụ 800 RPS ở SLO đã đo.", interpretation: "Có thể giữ 700 RPS với một drain và một lỗi khác nếu còn 4 pod." },
    ], diagnosis: 'PDB phải thể hiện mức gián đoạn chấp nhận được dựa trên capacity. Không giải quyết bằng bỏ qua eviction; cần đủ replica, bố trí node và chiến lược nâng cấp có kiểm chứng.',
    strategies: [
      { name: "MaxUnavailable 1", mechanism: "Giữ 6 replica, cho phép một eviction tự nguyện và chờ pod thay thế Ready trước bước tiếp.", tradeoff: "Tiến độ chậm hơn drain hàng loạt nhưng đủ capacity theo giả định tải 700 RPS." },
      { name: "Giữ minAvailable 100%", mechanism: "Không cho eviction khi số replica không đổi.", tradeoff: 'Giữ trạng thái cũ nhưng upgrade không tiến; không bảo vệ khi node tự chết.' },
      { name: "Tám replica rồi drain 2", mechanism: "Cấp 8 replica và ngân sách 2 eviction, đo headroom node trước khi chạy.", tradeoff: 'Nhanh hơn và tốn thêm capacity; không cần thiết ở tải thấp nhưng hữu ích khi tải tăng.' },
    ], recommended: 0,
    code: shell(['kubectl get pdb -n api', 'kubectl get pods -n api -l app=orders -o wide', 'kubectl describe pdb -n api orders', 'kubectl apply --dry-run=server -f orders-pdb.yaml', 'kubectl apply -f orders-pdb.yaml', 'kubectl drain node-a --ignore-daemonsets --timeout=10m', 'kubectl get pods -n api -l app=orders -w', 'kubectl get pdb -n api orders', 'kubectl get endpointslices -n api -l kubernetes.io/service-name=orders']),
    runbook: [{ title: 'Đếm ngân sách thực', note: 'So healthy/desired/disruptionsAllowed và node placement; dùng RPS capacity đã đo.', code: 'runbook.sh:1-3' }, { title: 'Drain theo eviction', note: "Review PDB maxUnavailable 1, giữ 6 replica, drain một node; không dùng disable-eviction để vượt hợp đồng.", code: 'runbook.sh:4-6' }, { title: 'Đợi thay thế Ready', note: "Chỉ nâng cấp node kế tiếp khi Ready capacity và PDB đã phục hồi, đồng thời kiểm tra một pod lỗi khác.", code: 'runbook.sh:7-9' }],
    fault: 'Một pod khác đã NotReady trước eviction', rollback: 'Dừng bước bảo trì mới, uncordon node chưa xử lý nếu thích hợp và khôi phục replica; không ép xoá thêm pod khi healthy giảm.',
    verification: ['Drain tiến được qua Eviction API.', "Ready capacity không dưới 700 RPS trong diễn tập.", 'Phân biệt voluntary disruption với node mất điện.'], followUp: "Tăng tải đến 1.100 RPS rồi tính lại replica và ngân sách trước khi giữ cùng PDB.",
    assess: ({ strategy, load, fault }) => {
      const total = strategy === 2 ? 8 : 6, budget = strategy === 0 ? 1 : strategy === 2 ? 2 : 0;
      const existingUnavailable = fault ? 1 : 0, evicted = Math.max(0, budget - existingUnavailable);
      const ready = total - evicted - existingUnavailable, cap = ready * 200, rate = 700 * load;
      return { metrics: [m('Replica Ready còn lại', ready, 'pod'), m('Capacity lúc drain', cap, 'RPS', rate, true), m('Eviction cho phép', evicted, 'pod', 1, true), m('Tải cần phục vụ', rate, 'RPS')], invariantHolds: evicted > 0 && cap >= rate,
        outcome: " Còn " + ready + " pod, capacity " + cap + " RPS; " + (evicted ? 'drain có ngân sách.' : 'không có eviction tự nguyện nên upgrade đứng.') };
    },
    review: { prompt: "Policy có 6 replica và phải cho phép drain một pod. Dòng nào làm upgrade không có đường tiến?", lines: ['apiVersion: policy/v1', 'kind: PodDisruptionBudget', 'metadata: {name: orders}', 'spec:', '  minAvailable: "100%"', '  selector:', '    matchLabels: {app: orders}'], bugs: [{ line: 5, why: "100% không chừa eviction khi desired replicas giữ 6; cần policy theo capacity, ví dụ maxUnavailable 1 trong giả định này." }], explain: 'PDB không tạo thêm pod và không ngăn lỗi bất ngờ; không sửa bằng bỏ qua Eviction API.' },
    estimate: { prompt: "6 pod×200 RPS. Một pod đã được eviction hợp lệ, sau đó pod khác bất ngờ lỗi. Công suất còn bao nhiêu RPS?", answer: 800, unit: 'RPS', solution: "(6−1−1)×200=800 RPS. Lỗi này xảy ra sau eviction; phải dừng eviction tiếp và đợi khôi phục ngân sách." },
    signals: [{ text: 'PDB tác động lên voluntary eviction.', correct: true, why: 'Drain dùng Eviction API sẽ kiểm ngân sách.' }, { text: 'PDB ngăn node mất điện.', correct: false, why: 'Không điều khiển được involuntary failure.' }, { text: 'Phải đợi pod thay thế Ready trước bước bảo trì tiếp.', correct: true, why: 'Replica tồn tại chưa đủ chứng minh capacity đã trở lại.' }, { text: "disruptionsAllowed 0 luôn chứng minh cluster bị lỗi.", correct: false, why: 'Có thể policy cố ý không cho eviction.' }],
    references: [{ title: 'Kubernetes PodDisruptionBudget', url: 'https://kubernetes.io/docs/tasks/run-application/configure-pdb/' }],
  },
  {
    id: 'ops-topology-skew', order: 1066, group: 'infra', level: 'Senior',
    title: 'Chín pod nhưng bảy pod cùng một zone', short: 'Topology skew',
    summary: 'Tính công suất sau mất zone và kiểm tra spread constraints cùng node capacity, không chỉ đếm replica tổng.',
    context: "API có 9 replica trên 3 zone nhưng scheduler đặt 7 pod ở zone A. Một diễn tập tắt zone A cho thấy chỉ còn 2 pod phục vụ.",
    invariant: "Mất bất kỳ một zone vẫn còn công suất ít nhất 1.500 RPS và placement có thể đạt trên tài nguyên hiện có.",
    assumptions: ["Mỗi pod phục vụ 300 RPS; tải cơ sở 1.500 RPS.", "Ba phương án có placement 7/1/1,4/4/4 và 3/3/3.", 'Tiêm lỗi: zone đông pod nhất mất; mô hình không tính thời gian reschedule, phải chịu được bằng pod đã Ready.'],
    systems: ['Scheduler', 'Zone A', 'ZoneB', 'ZoneC'],
    evidence: [
      { source: 'Pod placement', observation: "kubectl getpods hiển thị 7 pod cùng zoneA.", interpretation: 'Replica cao không tự đồng nghĩa fault domain độc lập.' },
      { source: 'Node labels', observation: "Một node pool thiếu topology.kubernetes.io/zone.", interpretation: 'Spread cần labels đúng và selector khớp workload.' },
      { source: 'Failure drill', observation: "Mất zone A, capacity từ 2.700 xuống 600 RPS.", interpretation: 'Không thể chờ autoscaling sau lỗi để bảo đảm tải ngay lập tức.' },
    ], diagnosis: 'Capacity phải được phân phối theo failure domain. Spread constraints chỉ điều khiển scheduling mới và cần tài nguyên hợp lệ trong từng zone.',
    strategies: [
      { name: 'Chín pod đặt tự do', mechanism: "Giữ placement 7/1/1 theo hiện trạng.", tradeoff: 'Có capacity bình thường lớn nhưng chịu lỗi zone rất kém.' },
      { name: 'Mười hai pod cân bằng', mechanism: "Cấp 4 pod/zone và đủ slot để đáp ứng spread.", tradeoff: "Tốn 33% pod hơn phương án 9 pod nhưng có headroom khi tải tăng." },
      { name: "Chín pod, spread 3/3/3", mechanism: "Dùng maxSkew 1 theo zone với selector đúng, đủ 3 slot mỗi zone và rollout lại có kiểm soát.", tradeoff: "Đủ theo tải cơ sở; mất zone còn 6 pod, tải tăng cao có thể cần thêm replica." },
    ], recommended: 2,
    code: shell(['kubectl get nodes -L topology.kubernetes.io/zone', 'kubectl get pods -n api -l app=feed -o wide', 'kubectl get deployment -n api feed -o yaml', 'kubectl apply --dry-run=server -f feed-spread.yaml', 'kubectl apply -f feed-spread.yaml', 'kubectl rollout status -n api deployment/feed', 'kubectl get pods -n api -l app=feed -o wide', 'kubectl get events -n api --sort-by=.lastTimestamp', 'kubectl get endpointslices -n api -l kubernetes.io/service-name=feed']),
    runbook: [{ title: 'Map pod sang zone', note: "Kiểm labels trên node, selector của constraint và capacity mỗi zone; không suy từ số replica tổng.", code: 'runbook.sh:1-3' }, { title: 'Rollout spread constraint', note: "Đặt maxSkew 1, topologyKey zone, khi không đủ slot phải Pending có chủ đích thay vì âm thầm dồn zone.", code: 'runbook.sh:4-6' }, { title: "Diễn tập mất zone", note: "Tắt traffic tới một zone trong môi trường thử, đo capacity sẵn có và kiểm tra reschedule riêng.", code: 'runbook.sh:7-9' }],
    fault: 'Zone có nhiều pod nhất không còn phục vụ', rollback: "Nếu DoNotSchedule làm rollout không tiến, dừng rollout và bổ sung slot/labels đúng; không xoá constraint mà chưa đánh giá lại rủi ro placement.",
    verification: ["Placement đạt mục tiêu theo zone trước khi tiêm lỗi.", "Mất zone vẫn đủ 1.500 RPS theo SLO đã đo.", "Không có pod Pending do selector/label sai."], followUp: "Thêm dependency zonal như NAT/cache vào diễn tập: pod trải đều chưa đủ nếu mọi pod dùng cùng egress.",
    assess: ({ strategy, load, fault }) => {
      const zones = strategy === 0 ? [7, 1, 1] : strategy === 1 ? [4, 4, 4] : [3, 3, 3];
      const total = zones.reduce((a, b) => a + b, 0), survivors = total - (fault ? Math.max(...zones) : 0), cap = survivors * 300, rate = 1500 * load;
      return { metrics: [m('Pod đang phục vụ', survivors, 'pod'), m('Capacity còn lại', cap, 'RPS', rate, true), m('Skew placement', Math.max(...zones) - Math.min(...zones), 'pod', 1), m('Pod đã cấp', total, 'pod')], invariantHolds: cap >= rate,
        outcome: " Placement " + zones.join('/') + ' còn ' + survivors + " pod, tương đương " + cap + " RPS trong kịch bản đã chọn." };
    },
    review: { prompt: "Deployment dùng label app=feed. Dòng nào khiến spread không đếm các pod cùng workload?", lines: ['topologySpreadConstraints:', '- maxSkew: 1', '  topologyKey: topology.kubernetes.io/zone', '  whenUnsatisfiable: DoNotSchedule', '  labelSelector:', '    matchLabels:', '      app: feeds', 'nodeSelector:', '  kubernetes.io/os: linux'], bugs: [{ line: 7, why: "Selector app=feeds không khớp app=feed, không đếm tập pod cần trải đều." }], explain: 'Constraint cần selector và failure domain đúng, đồng thời node có labels và tài nguyên thật.' },
    estimate: { prompt: "9 pod trải 3/3/3, mỗi pod 300 RPS. Mất một zone thì còn bao nhiêu RPS?", answer: 1800, unit: 'RPS', solution: "(9−3)×300=1.800 RPS, không phải capacity trước lỗi 2.700 RPS." },
    signals: [{ text: "Tổng replica không mô tả phân bố failure domain.", correct: true, why: "Nhiều pod có thể cùng hỏng theo zone." }, { text: "Spread constraint tự tạo node trong zone thiếu.", correct: false, why: 'Cần node capacity riêng hoặc autoscaler được cấu hình phù hợp.' }, { text: 'Selector sai có thể làm spread không bảo vệ workload.', correct: true, why: 'Đếm sai tập pod.' }, { text: "Có 9 pod chứng minh mất zone vẫn còn 6 pod.", correct: false, why: "Chỉ đúng khi placement 3/3/3." }],
    references: [{ title: 'Kubernetes topology spread constraints', url: 'https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/' }],
  },
  {
    id: 'ops-secret-rotation', order: 1067, group: 'infra', level: 'Senior',
    title: 'Secret đã đổi nhưng connection pool vẫn dùng mật khẩu cũ', short: 'Secret rotation',
    summary: 'Xoay credential theo giai đoạn, xác minh kết nối mới và phân biệt env snapshot với volume cập nhật.',
    context: "DB đổi mật khẩu lúc 10: 00. Kubernetes Secret được cập nhật nhưng app đọc từ env chỉ lúc khởi động; pool cũ vẫn chạy tới khi recycle rồi toàn bộ connect mới lỗi.",
    invariant: "Chỉ revoke credential khi mọi process đã xác nhận dùng credential còn lại; giữ cả hai qua rollback và kết thúc overlap trong ngân sách tối đa 30 phút đã duyệt.",
    assumptions: ["Có 40 process×tải, làm tròn lên; mỗi process có tối đa 10 connection. Rollout tiến đều để ước lượng nhóm chưa cập nhật; production phải dùng số ACK thật.", "Rollout bình thường mất 8 phút, tiêm lỗi kéo dài thành 23 phút. Gate ở phút 20 sẽ abort; rollback về v1 cần thêm 8 phút và kiểm kết nối mới thêm 1 phút. Giữ cả v1/v2 hợp lệ cho tới ACK rollback, nên overlap lúc abort là 29 phút, không phải 20.", "Hai user có quyền tương đương, DB hỗ trợ credential riêng và ngân sách overlap tối đa 30 phút được duyệt trước. Nếu rollback chưa ACK khi hết ngân sách phải chặn/cô lập process chưa đạt hoặc dùng quy trình sự cố; không giả định rollback tức thì."],
    systems: ['Secret manager', 'App configuration', 'Connection pools', 'Database auth'],
    evidence: [
      { source: 'DB auth errors', observation: 'Lỗi chỉ tăng khi pool tạo connection mới.', interpretation: 'Connection cũ không xác minh lại mật khẩu mỗi query.' },
        { source: 'Pod environment', observation: "Process vẫn có version secret v1 dù Secret resource là v2.", interpretation: 'Env không tự đổi theo Secret sau khởi động.' },
      { source: 'Rotation job', observation: "Job revoke user cũ ngay sau update Secret.", interpretation: 'Không có gate chứng minh runtime đã nhận và dùng credential mới.' },
    ], diagnosis: "Secret distribution và credential activation là hai bước khác nhau. Dùng overlap có trần, rollout/reload và test connect mới trước revoke; không in secret value để debug.",
    strategies: [
      { name: 'Thay mật khẩu một lần', mechanism: "Revoke credential cũ tại thời điểm update Secret, không rollout process.", tradeoff: 'Nhanh nhưng các process cũ không thể mở connection mới.' },
        { name: "Hai user, gate và rollback có budget", mechanism: "Cấp v2 cùng quyền, giữ v1, rollout và test connect. Hoàn tất thì revoke v1 sau ACK; quá gate 20 phút thì giữ cả hai, rollback 8 phút, kiểm v1 thêm 1 phút rồi mới revoke v2.", tradeoff: 'Abort có thể dùng 29 phút overlap trong budget 30 phút đã duyệt; cần cleanup, audit và cách xử lý process không ACK.' },
      { name: "Sleep 10 phút rồi revoke", mechanism: "Rollout process nhưng chỉ đợi một timer 10 phút.", tradeoff: "Đơn giản, chỉ an toàn nếu hoàn tất trong 10 phút; nhóm chậm làm connect lỗi." },
    ], recommended: 1,
    code: shell(['kubectl get pods -n api -l app=billing', 'kubectl get secret -n api db-client -o jsonpath="{.metadata.resourceVersion}"', 'kubectl logs -n api deploy/billing --since=5m', 'kubectl apply -f credential-v2-reference.yaml', 'kubectl rollout restart -n api deployment/billing', 'kubectl rollout status -n api deployment/billing --timeout=20m', 'kubectl logs -n api deploy/billing --since=5m', 'kubectl get pods -n api -l app=billing', 'kubectl rollout history -n api deployment/billing']),
      runbook: [{ title: "Xác định đường đọc secret", note: "Kiểm env/volume/reload và credential version metadata, không dump mật khẩu ra logs hoặc shell history.", code: 'runbook.sh:1-3' }, { title: "Kích hoạt user mới", note: "Cấp user theo nguyên tắc quyền tối thiểu bên DB rồi update reference/rollout; gate connect mới từng process. Timeout của rollout chuyển sang nhánh abort, không revoke credential nào ngay.", code: 'runbook.sh:4-6' }, { title: 'Revoke sau ACK hai nhánh', note: "Success: ACK v2 rồi revoke v1. Abort: giữ cả hai, rollout lại reference v1 và kiểm đủ ACK v1 rồi revoke v2; dành 9 phút rollback/kiểm chứng trong tổng budget 30 phút.", code: 'runbook.sh:7-9' }],
      fault: "Rollout credential mất 23 phút thay 8 phút", rollback: "Gate 20 phút dừng promote nhưng cả v1/v2 vẫn hợp lệ. Quay lui reference v1 có kiểm soát trong 8 phút, xác minh connect mới thêm 1 phút, chỉ revoke v2 sau đủ ACK. Nếu vượt tổng 30 phút phải xử lý process chưa ACK theo kế hoạch cô lập; credential bị lộ cần quy trình khẩn khác.",
    verification: ["Mỗi process test kết nối mới, không chỉ query qua pool cũ.", "Permission user mới bằng tập quyền đã duyệt.", "Job cleanup kiểm tra không còn traffic dùng user cũ trước revoke."], followUp: "Tạo canary dùng connection lifetime rất ngắn để phá ảo giác pool cũ vẫn chứng minh rotation thành công.",
    assess: ({ strategy, load, fault }) => {
      const processes = Math.ceil(40 * load), rollout = 8 + (fault ? 15 : 0), aborted = strategy === 1 && rollout >= 20;
      const overlap = strategy === 0 ? 0 : strategy === 2 ? 10 : aborted ? 20 + 8 + 1 : rollout + 1;
      const failures = strategy === 0 ? processes : strategy === 2 ? Math.ceil(processes * Math.max(0, 1 - 10 / rollout)) : 0;
      return { metrics: [m("Process connect lỗi", failures, 'process', 0), m('Rollout cần', rollout, 'phút'), m('Overlap thực qua cleanup', overlap, 'phút', 30), m('Rotation bị dừng', aborted ? 1 : 0, 'lần')], invariantHolds: failures === 0 && overlap <= 30,
        outcome: aborted ? 'Gate phút 20 abort khi process đang trộn v1/v2; giữ cả hai qua 8 phút rollback và 1 phút kiểm v1. Revoke v2 ở phút 29 sau ACK, bảo toàn kết nối nhưng rotation sang v2 chưa hoàn tất.' : 'Overlap ' + overlap + ' phút, rollout cần ' + rollout + ' phút; ' + failures + ' process chưa có credential hợp lệ cho kết nối mới theo mô hình.' };
    },
    review: { prompt: "App đọc password từ env lúc khởi động. Dòng nào bỏ qua việc activate credential trong process?", lines: ['steps:', '  - create_db_user: billing_v2', '  - update_secret_reference: db-v2', '  - verify: secret_resource_version', '  - revoke_db_user: billing_v1', '  - check: new_connection_errors'], bugs: [{ line: 5, why: "Resource Secret đã đổi không chứng minh process đã reload env hoặc mở được connection v2; revoke sớm làm connect mới lỗi." }], explain: "Cần rollout/reload và test connect mới từng process, trước khi revoke user cũ." },
    estimate: { prompt: "40 process, tối đa 10 connection/process. Cần kiểm chứng tối đa bao nhiêu connection mới trong một lượt drain/refill toàn pool?", answer: 400, unit: 'connection', solution: "40×10=400 connection; giới hạn rate để tránh connection storm." },
    signals: [{ text: "Secret đọc qua env không tự sửa env process đang chạy.", correct: true, why: "Env được lấy lúc tạo container." }, { text: "Query qua TCP connection cũ chứng minh password mới đúng.", correct: false, why: "Auth thường chỉ xảy ra khi open connection." }, { text: "Gate cần đo dùng credential mới ở runtime.", correct: true, why: "Resource version không đủ." }, { text: "Overlap hai credential nên giữ vô hạn.", correct: false, why: "Tăng bề mặt truy cập và làm rotation không hoàn tất." }],
    references: [{ title: 'Kubernetes Secrets: env and volume updates', url: 'https://kubernetes.io/docs/concepts/configuration/secret/' }],
  },
  {
    id: 'ops-trace-sampling', order: 1068, group: 'infra', level: 'Senior',
    title: 'Giữ trace lỗi mà collector không trở thành nút nghẽn', short: 'Trace sampling',
    summary: 'So head sampling, giữ mọi trace và tail sampling theo ngân sách ingest, export và bộ nhớ chờ quyết định.',
    context: "Head sampling 10% bỏ mất nhiều trace lỗi hiếm. Đội vận hành định giữ tất cả lỗi bằng tail sampling nhưng chưa tính số span phải đệm trước khi biết trace có lỗi.",
    invariant: "Giữ ít nhất 90% trace lỗi theo giả định lấy mẫu và không vượt 512 MiB đệm hoặc 5.000 span/s export.",
    assumptions: ["Cơ sở 1.000 trace/s, mỗi trace 12 span, mỗi span 800 byte; tỷ lệ lỗi 2%.", "Tail sampling chờ 30 giây, giữ 100% trace lỗi và 1% trace thành công; đây là mô hình kỳ vọng, không bảo đảm mọi trace phân tán đầy đủ.", "Tiêm lỗi: span kết thúc chậm làm decision wait tăng lên 60 giây; phải route cùng trace về cùng nơi ra quyết định."],
    systems: ['SDK spans', 'Collector ingest', 'Sampling decision', 'Trace storage'],
    evidence: [
      { source: 'Incident trace search', observation: "Trong 100 request lỗi chỉ có khoảng 10 trace được lưu.", interpretation: "Head sampling 10% không biết kết quả lỗi ở cuối request." },
      { source: 'Collector heap', observation: 'Bộ nhớ tăng theo số trace chờ quyết định.', interpretation: 'Tail sampling vẫn phải nhận và giữ nhiều span sẽ bị bỏ về sau.' },
      { source: 'Collector routing', observation: 'Span cùng trace đi vào hai instance khác nhau.', interpretation: 'Tail policy có thể quyết định trên trace thiếu; cần affinity theo traceID.' },
    ], diagnosis: 'Sampling có hai ngân sách khác nhau: dữ liệu nhận trước quyết định và dữ liệu export sau quyết định. Không lấy tỷ lệ export thấp để suy bộ nhớ ingest thấp.',
    strategies: [
      { name: "Head sampling 10%", mechanism: "Quyết định tại đầu trace theo traceID, chỉ gửi 10% trace.", tradeoff: "Rẻ và dễ nhất quán qua propagation; kỳ vọng chỉ giữ 10% lỗi." },
      { name: 'Lưu toàn bộ trace', mechanism: 'Không sampling, export mọi span.', tradeoff: 'Giữ đầy đủ khi pipeline đủ capacity nhưng vượt ngân sách export ở tải cơ sở.' },
      { name: 'Tail sampling có trần', mechanism: "Giữ lỗi và 1% thành công sau khi chờ, đặt trần trace đang chờ và route theo traceID.", tradeoff: 'Cần bộ nhớ lớn hơn; khi vượt trần phải ghi rõ tỷ lệ trace bị bỏ và giảm phạm vi thu thập.' },
    ], recommended: 2,
    code: shell(['kubectl top pods -n telemetry', 'kubectl logs -n telemetry deploy/otel-collector --since=5m', 'curl -s http://localhost:8888/metrics', 'otelcol-contrib validate --config=collector-tail.yaml', 'kubectl apply -f collector-tail.yaml', 'kubectl rollout status -n telemetry deployment/otel-collector', 'curl -s http://localhost:8888/metrics', 'kubectl top pods -n telemetry', 'kubectl logs -n telemetry deploy/otel-collector --since=10m']),
    runbook: [{ title: 'Đếm ingest và bộ nhớ', note: 'Đo span/trace, độ trễ span cuối và số trace đang chờ; tách exporter queue khỏi tail buffer.', code: 'runbook.sh:1-3' }, { title: 'Canary sampling', note: 'Validate đúng phiên bản collector, cấu hình trace affinity và memory limit; giữ metrics tổng độc lập với sampling.', code: 'runbook.sh:4-6' }, { title: 'Thử trace chậm', note: 'Tiêm span cuối chậm, kiểm tỷ lệ trace lỗi giữ được và số trace bị bỏ khi buffer đầy.', code: 'runbook.sh:7-9' }],
    fault: "Decision wait phải tăng từ 30 lên 60 giây", rollback: 'Nếu collector gần đầy bộ nhớ, giảm nguồn hoặc sampling ở các route ít quan trọng, scale bộ quyết định có affinity; không bỏ memory limit để cố giữ mọi trace.',
    verification: ['Đối chiếu số request lỗi từ metrics với trace lỗi được lưu.', 'Span cùng trace đi vào cùng bộ quyết định.', 'Bộ nhớ và export giữ trong ngân sách dưới tải đã chọn.'], followUp: "So policy giữ mọi trace chậm với policy giữ lỗi; tính ảnh hưởng khi trace chậm chiếm 20%.",
    assess: ({ strategy, load, fault }) => {
      const traces = 1000 * load, spans = traces * 12, keep = strategy === 0 ? 0.1 : strategy === 1 ? 1 : 0.02 + 0.98 * 0.01;
      const ram = strategy === 2 ? spans * 800 * (fault ? 60 : 30) / 1048576 : 8;
      const exported = spans * keep, errorCoverage = strategy === 0 ? 10 : 100;
      return { metrics: [m('Trace lỗi giữ được', errorCoverage, '%', 90, true), m('RAM chờ quyết định', ram, 'MiB', 512), m('Export sau sampling', exported, 'span/s', 5000), m('Ingest trước quyết định', strategy === 0 ? spans * 0.1 : spans, 'span/s')], invariantHolds: errorCoverage >= 90 && ram <= 512 && exported <= 5000,
        outcome: " Export " + finite(exported) + " span/s nhưng phải dành khoảng " + finite(ram) + " MiB cho giai đoạn trước quyết định." };
    },
    review: { prompt: "Muốn tail sampling giữ mọi trace lỗi. Dòng SDK nào làm collector không bao giờ thấy 90% trace?", lines: ['exporters:', '  otlp_endpoint: http://collector:4317', 'sdk:', '  sampler: traceidratio', '  ratio: 0.10', 'collector:', '  policy: keep_error_traces'], bugs: [{ line: 5, why: "Head sampling 10% ở SDK đã bỏ phần lớn trace trước khi tail policy có thể quan sát lỗi." }], explain: 'Tail sampling không khôi phục span chưa từng được gửi; cần cân bằng chi phí ingest và mức bao phủ lỗi.' },
    estimate: { prompt: "1.000 trace/s×12 span×800 byte×30 s chờ. Bỏ qua overhead, cần bao nhiêu MiB?", answer: 274.658203125, unit: 'MiB', solution: "1.000×12×800×30/1.048.576≈274,66 MiB; thực tế cần cộng overhead." },
    signals: [{ text: 'Tail sampling phải thấy span trước khi quyết định.', correct: true, why: 'Kết quả lỗi có thể nằm ở span cuối.' }, { text: "Export 1% nghĩa là chỉ cần RAM cho 1% ingest.", correct: false, why: 'Buffer trước quyết định còn chứa trace sẽ bị bỏ.' }, { text: 'Metrics tổng nên độc lập với tỷ lệ trace được lưu.', correct: true, why: 'Không dùng mẫu trace thiên lệch để tính toàn bộ error rate.' }, { text: 'Tail policy lấy lại được trace SDK đã bỏ.', correct: false, why: 'Không có dữ liệu để khôi phục.' }],
    references: [{ title: 'OpenTelemetry sampling concepts', url: 'https://opentelemetry.io/docs/concepts/sampling/' }, { title: 'OpenTelemetry Collector configuration', url: 'https://opentelemetry.io/docs/collector/configuration/' }],
  },
  {
    id: 'ops-error-budget-burn', order: 1069, group: 'infra', level: 'Senior',
    title: "Lỗi 2% kéo dài nhưng alert 5% không báo", short: 'Error budget burn',
    summary: 'Tính burn rate từ SLO, thời gian hết ngân sách và chính sách dừng rollout khi lỗi kéo dài.',
    context: "API có SLO 99,9% trong 30 ngày. Alert cũ chỉ báo khi error rate trên 5%; phiên bản mới lỗi 2% suốt một giờ mà chưa đánh thức on-call.",
    invariant: "Page khi sustained burn vượt 14,4 lần trên cả cửa sổ 5 phút và 1 giờ; không page một gai lỗi 30 giây riêng lẻ theo giả định đã nêu.",
    assumptions: ["Cơ sở 1.000 RPS, ngân sách lỗi 0,1%; tháng mô hình 30 ngày với rate đều.", "Phiên bản lỗi kéo dài có error rate 2%; tải nhân số request nhưng không đổi tỷ lệ lỗi.", "Tiêm lỗi: chỉ có gai lỗi 40% trong 30 giây rồi trở lại 0%; tính trung bình trên 5 phút và 1 giờ sau khi gai kết thúc."],
    systems: ['User requests', 'SLI recording', 'Burn alert', 'Rollout controller'],
    evidence: [
      { source: 'SLI by version', observation: "Version mới lỗi 2%, version cũ dưới 0,1%.", interpretation: "Có tín hiệu regression dù thấp hơn ngưỡng 5% cũ." },
      { source: 'Alert rules', observation: 'Rule chỉ xét error_ratio>0.05.', interpretation: "Ngưỡng không gắn với SLO nên chấp nhận burn 20 lần." },
      { source: 'Budget report', observation: "Một giờ lỗi 2% tiêu khoảng 2,78% ngân sách tháng.", interpretation: 'Cần phản ứng theo tốc độ tiêu ngân sách thay vì chờ lỗi lớn hơn.' },
    ], diagnosis: "Burn rate là error ratio chia 0,001. Dùng cửa sổ ngắn và dài cùng đạt ngưỡng để bắt lỗi kéo dài mà không page gai ngắn; xác định hành động dừng rollout riêng.",
    strategies: [
      { name: "Ngưỡng lỗi 5%", mechanism: "Chỉ page khi tỷ lệ lỗi một giờ vượt 5%.", tradeoff: "Ít page nhưng bỏ sót regression 2% kéo dài." },
      { name: 'Hai cửa sổ cùng burn', mechanism: "Page khi cả 5 phút và 1 giờ đều burn>14,4; dừng rollout khi page được xác minh.", tradeoff: 'Phải có recording rules/traffic đủ lớn; cần thêm cặp cửa sổ cho burn chậm hơn.' },
      { name: "Một cửa sổ 1 phút", mechanism: "Page khi error ratio 1 phút vượt 0,1%.", tradeoff: "Nhạy nhưng dễ page gai 30 giây hoặc traffic ít." },
    ], recommended: 1,
    code: shell(['promtool check rules slo-rules.yml', 'curl -s http://localhost:9090/api/v1/rules', 'kubectl logs -n api deploy/orders --since=1h', 'promtool test rules slo-rule-tests.yml', 'kubectl apply -f slo-alert-rules.yaml', 'kubectl rollout pause -n api deployment/orders', 'curl -s http://localhost:9090/api/v1/alerts', 'kubectl rollout history -n api deployment/orders', 'kubectl get deployment -n api orders']),
    runbook: [{ title: 'Kiểm mẫu số SLI', note: 'Xác định request đủ điều kiện, lỗi nào tính và nhóm version; tránh đếm retries như người dùng độc lập.', code: 'runbook.sh:1-3' }, { title: 'Test hai loại lỗi', note: "Rule test gồm lỗi 2% kéo dài và gai 40%/30 giây; liên kết alert với hành động pause đã review.", code: 'runbook.sh:4-6' }, { title: 'Đo phản ứng', note: 'Đối chiếu thời điểm alert với số ngân sách đã dùng và kiểm bằng chứng trước khi rollback.', code: 'runbook.sh:7-9' }],
    fault: "Gai lỗi 40% chỉ kéo dài 30 giây", rollback: "Nếu rule page liên tục vì traffic thấp hoặc mẫu số sai, giữ pause rollout thủ công và sửa rule có test; không đơn giản tăng ngưỡng lỗi lên 5%.",
    verification: ["Regression 2% kéo dài phải được phát hiện.", "Gai 30 giây riêng lẻ không page theo policy hai cửa sổ.", 'Alert thể hiện service, SLO và runbook hành động.'], followUp: "Thêm cặp cửa sổ 6 giờ/30 phút cho burn 6 lần và đo thời gian phát hiện.",
    assess: ({ strategy, load, fault }) => {
      const rate = 1000 * load, err5 = fault ? 0.4 * 30 / 300 : 0.02, err60 = fault ? 0.4 * 30 / 3600 : 0.02;
      const burn = err60 / 0.001, page = strategy === 0 ? err60 > 0.05 : strategy === 1 ? err5 / 0.001 > 14.4 && burn > 14.4 : (fault ? 0.2 : 0.02) > 0.001;
      const budgetUsed = err60 * 3600 / (0.001 * 30 * 86400) * 100;
      const properAction = fault ? !page : page;
      return { metrics: [m("Burn trên 1 giờ", burn, 'lần'), m("Budget đã dùng 1 giờ", budgetUsed, '%'), m("Request lỗi 1 giờ", rate * err60 * 3600, 'req'), m('Page được tạo', page ? 1 : 0, 'page')], invariantHolds: properAction,
        outcome: " Burn 1 giờ là " + finite(burn) + " lần, dùng " + finite(budgetUsed) + '% ngân sách tháng; policy ' + (page ? 'page.' : 'không page.') };
    },
    review: { prompt: 'Policy muốn hai cửa sổ cùng cháy để bỏ gai ngắn. Dòng nào biến điều kiện thành quá nhạy?', lines: ['alert: FastBurn', 'expr: |', '  (error_ratio_1h / 0.001 > 14.4)', '  or', '  (error_ratio_5m / 0.001 > 14.4)', 'for: 0m', 'labels:', '  severity: page'], bugs: [{ line: 4, why: "Dùng or khiến chỉ một cửa sổ ngắn cao cũng page; policy đã nêu cần and giữa hai cửa sổ." }], explain: "Đây là lỗi so với policy cụ thể, không khẳng định mọi rule dùng or đều sai; các cặp cửa sổ khác nhau có thể nối bằng or." },
    estimate: { prompt: "SLO 99,9%, lỗi 2% liên tục, rate đều. Burn rate bằng bao nhiêu?", answer: 20, unit: 'lần', solution: "0,02/0,001=20; nếu giữ nguyên lỗi thì ngân sách 30 ngày hết trong 1,5 ngày." },
    signals: [{ text: "Lỗi 2% có thể nghiêm trọng với SLO 99,9%.", correct: true, why: "Burn 20 lần ngân sách cho phép." }, { text: "Mọi SLO đều nên alert ở ngưỡng 5%.", correct: false, why: 'Ngưỡng phải gắn error budget và hành động.' }, { text: 'Hai cửa sổ giúp phân biệt gai ngắn và lỗi kéo dài.', correct: true, why: 'Cửa sổ dài xác nhận tác động đủ lâu.' }, { text: 'Burn ratio đổi khi chỉ nhân RPS mà error ratio giữ nguyên.', correct: false, why: 'Ratio không đổi, số request lỗi tuyệt đối tăng.' }],
    references: [{ title: 'Google SRE Workbook: alerting on SLOs', url: 'https://sre.google/workbook/alerting-on-slos/' }],
  },
  {
    id: 'ops-region-capacity-drill', order: 1070, group: 'infra', level: 'Senior',
    title: 'DR có đủ server nhưng dependency không chịu nổi tải chuyển vùng', short: 'Regional capacity',
    summary: 'Lập ngân sách failover theo nút thắt end-to-end, warm capacity và quota đã được diễn tập.',
    context: "Region dự phòng có API autoscaling nhưng database chỉ chịu 900 RPS. Khi chuyển toàn bộ 1.600 RPS, API lên đủ pod mà DBpool và retry vẫn làm service sập.",
    invariant: 'Region còn lại đủ công suất tối thiểu của API, DB và egress để phục vụ tải được nhận, không dựa vào scaling chưa xảy ra.',
    assumptions: ["Tải cần chuyển cơ sở 1.600 RPS, DB cần một transaction/request.", "Ba kế hoạch có capacity API/DB/egress lần lượt 2.400/900/2.000,1.800/1.800/1.800 và 2.400/2.400/2.200 RPS.", "Tiêm lỗi: egress của region nhận tải mất 25% capacity; không mô phỏng lag dữ liệu hay quyền ghi, phải kiểm riêng."],
    systems: ['Global routing', 'API warm pool', 'Database capacity', 'Egress quota'],
    evidence: [
      { source: 'Failover load test', observation: "API CPU 40% nhưng DB connection wait tăng.", interpretation: 'API không phải nút thắt hiện tại.' },
      { source: 'Quota inventory', observation: "NAT và đối tác chỉ cho 2.000 RPS ở region dự phòng.", interpretation: 'Scale node không tự nâng quota egress.' },
      { source: 'DR drill record', observation: "Lần thử trước chỉ dùng 300 RPS.", interpretation: "Chưa có bằng chứng chịu tải failover 1.600 RPS." },
    ], diagnosis: 'Capacity failover là min của mọi tầng cần thiết, tính với hệ thống đã warm và quota khả dụng. Phải đo chuyển tải theo nấc và có admission/rollback.',
    strategies: [
      { name: 'Chỉ mở rộng API', mechanism: "Chuẩn bị nhiều API nhưng giữ DB 900 RPS.", tradeoff: "Nhìn đẹp trên dashboard pod, nút thắt DB vẫn còn." },
      { name: "Warm cả chuỗi 1.800 RPS", mechanism: "Cấp API, DB, egress cùng mức 1.800 RPS và diễn tập đủ tải.", tradeoff: 'Chi phí vừa phải, headroom thấp nếu egress mất capacity.' },
      { name: 'Headroom theo nút thắt', mechanism: "Cấp 2.400 RPS choAPI/DB, 2.200 RPS egress và chạy thử mất 25% egress.", tradeoff: 'Tốn tài nguyên nhưng có dư địa theo fault đã chốt; vẫn cần xác minh dữ liệu và dependencies khác.' },
    ], recommended: 2,
    code: shell(['kubectl --context=dr get deployments -n api', 'kubectl --context=dr top pods -n api', 'kubectl --context=dr get resourcequota -A', 'kubectl --context=dr apply -f warm-capacity.yaml', 'kubectl --context=dr rollout status -n api deployment/api', 'kubectl --context=dr get pods -n api', 'curl -fsS https://dr.example.test/readiness', 'kubectl --context=dr logs -n api deploy/api --since=10m', 'kubectl --context=dr top nodes']),
    runbook: [{ title: 'Lập bảng capacity', note: 'Đo cả DB transaction, API và egress quota; ghi capacity đã sẵn sàng, không dùng mong muốn autoscaling.', code: 'runbook.sh:1-3' }, { title: 'Warm trước khi chuyển', note: 'Chuẩn bị dữ liệu/cache/pool và capacity, ramp bằng traffic thử có kiểm soát theo nấc.', code: 'runbook.sh:4-6' }, { title: 'Thử giảm dependency', note: "Giảm 25% egress, theo dõi SLO và queues; chỉ nhận tải đã được chứng minh chịu được.", code: 'runbook.sh:7-9' }],
    fault: "Egress tại region nhận tải giảm 25%", rollback: 'Dừng tăng traffic khi queue hoặc error rate vượt ngưỡng; route lại phần chưa chuyển nếu region cũ còn an toàn, hoặc load shed rõ ràng theo ưu tiên nghiệp vụ.',
    verification: ['Đạt tải failover đủ lâu sau warm-up.', 'Không có queue tăng ởDB/egress.', 'Diễn tập cả quota và dữ liệu đọc/ghi ngoài bài capacity này.'], followUp: 'Thêm dependency thanh toán chỉ có ở region cũ vào đồ thị failover và nêu kế hoạch degraded mode.',
    assess: ({ strategy, load, fault }) => {
      const caps = [[2400, 900, 2000], [1800, 1800, 1800], [2400, 2400, 2200]][strategy];
      const egress = caps[2] * (fault ? 0.75 : 1), capacity = Math.min(caps[0], caps[1], egress), rate = 1600 * load;
      return { metrics: [m('Capacity end-to-end', capacity, 'RPS', rate, true), m('DB được cấp', caps[1], 'txn/s'), m('Egress còn lại', egress, 'RPS'), m('Queue tăng mỗi phút', Math.max(0, rate - capacity) * 60, 'req', 0)], invariantHolds: capacity >= rate,
        outcome: " Capacity thực là min(API, DB, egress)=" + finite(capacity) + " RPS so với " + finite(rate) + " RPS cần nhận." };
    },
    review: { prompt: "Đánh dấu dòng kết luận readiness failover từ duy nhất một tầng.", lines: ['api_capacity_rps: 2400', 'database_capacity_rps: 900', 'egress_capacity_rps: 2000', 'required_failover_rps: 1600', 'failover_ready: api_capacity_rps >= required_failover_rps', 'ramp_steps: [10, 25, 50, 100]'], bugs: [{ line: 5, why: "Phải so capacity nhỏ nhất của chuỗi phụ thuộc; DB 900 RPS không đủ 1.600 RPS." }], explain: "Nhiều pod hoặc CPU rảnh không chứng minh toàn request path đã có đủ capacity." },
    estimate: { prompt: "API 2.400 RPS, DB 2.400 RPS, egress 2.200 RPS giảm 25%. End-to-end còn bao nhiêu RPS?", answer: 1650, unit: 'RPS', solution: "Egress=2.200×0,75=1.650; min(2.400,2.400,1.650)=1.650 RPS." },
    signals: [{ text: 'Capacity toàn chuỗi bị giới hạn bởi tầng yếu nhất.', correct: true, why: 'Mỗi request cần đi qua các dependency bắt buộc.' }, { text: 'Autoscaling API tự tăng quota đối tác.', correct: false, why: 'Quota là giới hạn riêng.' }, { text: 'Drill phải dùng tải gần tình huống thật.', correct: true, why: "300 RPS không chứng minh 1.600 RPS." }, { text: "Capacity đủ đồng nghĩa RPO dữ liệu bằng 0.", correct: false, why: 'Replication và quyền ghi là các yêu cầu khác.' }],
    references: [{ title: 'Google SRE: handling overload', url: 'https://sre.google/sre-book/handling-overload/' }],
  },
  {
    id: 'ops-zonal-partition', order: 1071, group: 'infra', level: 'Senior',
    title: 'Pod vẫn Running nhưng một zone không gọi được dependency', short: 'Zonal partition',
    summary: 'Dùng bằng chứng theo đường mạng, tránh suy health từ trạng thái pod và kiểm tra tác động của retry khi mất kết nối một chiều.',
    context: "Zone A vẫn nhận được traffic từ ingress nhưng không đi được tới kho cấu hình. Probe /live trả 200 nên client tiếp tục đổ vào nhóm không thể hoàn thành request.",
    invariant: 'Request cần dependency không được quảng bá vào nhóm mất đường tới dependency; tải chuyển sang nhóm còn lại không vượt capacity.',
    assumptions: ["Tải cơ sở 900 RPS, ba zone chia đều, mỗi zone chịu 600 RPS. Gateway có ngân sách tổng 1.500 attempt/s, tính cả lần đầu và retry.", 'Tiêm lỗi: zone A mất đường tới dependency nhưng ingress vẫn vào được.', "Retry tối đa một lần chỉ tại gateway nếu được cho phép; giả định retry chọn được zone khỏe. Hai zone khỏe còn 1.200 RPS. Bài yêu cầu rút nhóm hỏng khỏi quảng bá: retry cứu kết quả cuối vẫn không đạt điều kiện không route vào nhóm đó."],
    systems: ['Ingress', 'Zone A app', 'ZoneB/C app', 'Config dependency'],
    evidence: [
      { source: 'Synthetic request by zone', observation: "Zone A hoàn thành 0% request cần cấu hình, B/C bình thường.", interpretation: 'Hỏng theo đường dependency, không phải toàn service chết.' },
      { source: 'Pod health', observation: "Pod Running và /live 200 ở cả ba zone.", interpretation: 'Liveness không chứng minh request nghiệp vụ hoàn thành được.' },
      { source: 'Network test', observation: 'A tới dependency timeout; ingress tớiA vẫn thành công.', interpretation: 'Đây là partition không đối xứng, health check từ ingress có thể bỏ sót.' },
    ], diagnosis: 'Cần health theo hợp đồng phục vụ và vị trí gọi. Readiness nên phản ánh dependency bắt buộc có kiểm soát, kết hợp circuit breaker/admission thay vì restart mọi pod.',
    strategies: [
      { name: 'Loại endpoint theo khả năng phục vụ', mechanism: 'NhómA mất dependency bắt buộc trở thành NotReady; chỉ B/C nhận request phù hợp.', tradeoff: 'Tải tập trung vào nhóm khỏe, phải có headroom và tránh kiểm sâu phụ thuộc không bắt buộc.' },
      { name: 'Chỉ kiểm /live', mechanism: 'GiữA trong rotation vì tiến trình còn chạy.', tradeoff: 'Ít thay đổi nhưng một phần request tiếp tục rơi vào đường hỏng.' },
      { name: 'Retry gateway một lần', mechanism: "GiữA nhưng cho request thất bại retry sang zone khác, giả định chọn được zone khỏe.", tradeoff: "Có thể cứu request idempotent, tăng thêm 300 RPS thử lại ở tải cơ sở và giữ tác động lên A." },
    ], recommended: 0,
    code: shell(['kubectl get pods -n api -l app=config-api -o wide', 'kubectl get endpointslices -n api -l kubernetes.io/service-name=config-api', 'kubectl logs -n api deploy/config-api --since=5m', 'kubectl apply -f dependency-readiness.yaml', 'kubectl apply -f zonal-route-policy.yaml', 'kubectl rollout status -n api deployment/config-api', 'kubectl get endpointslices -n api -l kubernetes.io/service-name=config-api', 'kubectl get networkpolicies -A', 'kubectl logs -n api deploy/config-api --since=10m']),
    runbook: [{ title: 'Kiểm tra đường gọi', note: "Chạy request nghiệp vụ và kết nối dependency từ từng zone; không dùng riêng pod phase để kết luận.", code: 'runbook.sh:1-3' }, { title: 'Rút đúng nhóm hỏng', note: 'Canary readiness/degraded mode theo dependency bắt buộc; giữ liveness chỉ kiểm tiến trình.', code: 'runbook.sh:4-6' }, { title: 'Đo tải chuyển', note: "Tiêm partition một chiều trong staging, xác nhận B/C không vượt 1.200 RPS và không retry nhiều tầng.", code: 'runbook.sh:7-9' }],
    fault: 'Zone A mất đường tới kho cấu hình, ingress vẫn vào được', rollback: 'Nếu readiness dependency kéo cả cụm xuống, dừng rollout policy, giữ route đã xác minh tốt và phân loại dependency bắt buộc/phụ trợ; không chỉ restart pod đồng loạt.',
    verification: ['Synthetic request theo zone phản ánh lỗi nghiệp vụ.', 'Endpoint bị rút đúng nhóm mất khả năng phục vụ.', 'Traffic/retry trên nhóm khỏe không vượt budget.'], followUp: "Thử kho cấu hình có cache last-known-good 10 phút và xác định dữ liệu nào được phép cũ.",
    assess: ({ strategy, load, fault }) => {
      const rate = 900 * load, badRoute = fault && strategy !== 0 ? rate / 3 : 0, retry = strategy === 2 ? badRoute : 0;
      const failures = strategy === 1 ? badRoute : 0, healthyCap = fault ? 1200 : 1800;
      const attempted = rate + retry, healthyLoad = rate - badRoute + retry;
      const capacityOk = healthyLoad <= healthyCap && attempted <= 1500;
      return { metrics: [m('Route vào nhóm mất dependency', badRoute, 'RPS', 0), m('Lỗi cuối do partition', failures, 'RPS', 0), m('Tải trên nhóm khỏe', healthyLoad, 'RPS', healthyCap), m('Lượt thử cả retry', attempted, 'RPS', 1500)], invariantHolds: badRoute === 0 && failures === 0 && capacityOk,
        outcome: finite(badRoute) + ' RPS vẫn vào nhóm hỏng, ' + finite(retry) + ' RPS retry và ' + finite(failures) + ' RPS lỗi cuối do partition. Gateway xử lý ' + finite(attempted) + ' attempt/s; retry thành công không thay thế yêu cầu rút endpoint hỏng.' };
    },
    review: { prompt: 'Dependency cấu hình là bắt buộc để phục vụ request. Dòng nào đang biến liveness thành readiness giả?', lines: ['readinessProbe:', '  httpGet:', '    path: /live', '    port: 8080', 'livenessProbe:', '  httpGet: {path: /live, port: 8080}'], bugs: [{ line: 3, why: '/live chỉ xác nhận tiến trình chạy, không phản ánh việc không hoàn thành được request cần cấu hình trong kịch bản này.' }], explain: 'Không chuyển kiểm dependency sâu vào liveness; cần endpoint readiness/degraded contract phù hợp để tránh restart dây chuyền.' },
    estimate: { prompt: "900 RPS chia đều 3 zone, mất một zone; mỗi zone khỏe 600 RPS. Headroom của hai zone còn lại là bao nhiêu RPS sau chuyển tải?", answer: 300, unit: 'RPS', solution: "2×600−900=300 RPS." },
    signals: [{ text: 'Partition có thể không đối xứng.', correct: true, why: "Ingress tới app được nhưng app tới dependency hỏng." }, { text: 'Pod Running chứng minh API hoàn thành nghiệp vụ.', correct: false, why: "Process phase không thay cho kiểm request path." }, { text: 'Rút endpoint làm tải dồn sang nhóm khỏe.', correct: true, why: "Cần capacity còn lại và retry budget." }, { text: 'Restart đồng loạt luôn sửa được đường mạng.', correct: false, why: "Lỗi có thể ở route/firewall/dependency, restart còn làm mất cache." }],
    references: [{ title: 'Kubernetes NetworkPolicy behavior', url: 'https://kubernetes.io/docs/concepts/services-networking/network-policies/' }, { title: 'Kubernetes readiness probes', url: 'https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/' }],
  },
  {
    id: 'ops-admission-outage', order: 1072, group: 'infra', level: 'Senior',
    title: 'Webhook admission chết làm cả rollout và việc sửa nó bị chặn', short: 'Admission outage',
    summary: 'Phân biệt fail-open và fail-closed theo policy, giới hạn phạm vi webhook và kiểm tra đường tự khôi phục.',
    context: 'Một validating webhook kiểm mọi resource, kể cả namespace chứa chính nó. Certificate webhook hết hạn; API tạo pod mới bị timeout, đội vận hành không rollout được bản sửa.',
    invariant: 'Policy bảo mật bắt buộc không bị bỏ qua; webhook có đường phục hồi được kiểm soát mà không chặn mọi thay đổi không liên quan.',
    assumptions: ["Cơ sở 20 admission request/s, kiểm 60% resource thuộc policy bảo mật; 40% không thuộc phạm vi cần kiểm.", "Webhook có 3 replica ở các node khác nhau; tiêm lỗi là endpoint webhook không gọi được.", "Policy đề xuất chỉ match resource/namespace cần thiết; đường sửa webhook được quản lý qua quyền break-glass có audit, không tự cho mọi tenant bypass."],
    systems: ['API server', 'Admission rules', 'Webhook service', 'Recovery operator'],
    evidence: [
      { source: 'API error', observation: "failed calling webhook: x 509 certificate has expired.", interpretation: 'Lỗi admission trước khi workload được tạo.' },
      { source: 'Webhook rules', observation: "Match mọi group/resource/namespace, failurePolicy=Fail.", interpretation: 'Một failure domain chặn cả resource không liên quan và bản sửa webhook.' },
      { source: 'Recovery drill', observation: 'Rollout webhook mới cũng gọi webhook cũ đang lỗi.', interpretation: "Có vòng phụ thuộc giữa control plane policy và đường khôi phục." },
    ], diagnosis: "Failure policy phải đi cùng phạm vi và tác động nghiệp vụ. Fail-open toàn bộ đánh đổi bảo mật; fail-closed toàn bộ có thể làm mất khả năng sửa. Cần scope hẹp, HA và đường phục hồi có audit.",
    strategies: [
      { name: 'Fail-closed mọi resource', mechanism: "Giữ match toàn cụm, fail khi webhook không gọi được.", tradeoff: "Không cho qua object chưa kiểm nhưng cũng chặn đường phục hồi." },
      { name: 'Fail-open toàn bộ', mechanism: "Ignore mọi lỗi gọi webhook để API tiếp tục.", tradeoff: "Tăng khả dụng nhưng có thể cho qua object vi phạm policy bắt buộc." },
      { name: 'Fail-closed đúng phạm vi', mechanism: 'Chỉ match tập bắt buộc; tách đường quản trị webhook có quyền và audit, HA đủ failure domain.', tradeoff: 'Cấu hình phức tạp hơn; phải chứng minh ngoại lệ không mở lỗ hổng cho tenant.' },
    ], recommended: 2,
    code: shell(['kubectl get validatingwebhookconfigurations', 'kubectl describe validatingwebhookconfiguration policy-check', 'kubectl get endpointslices -n policy', 'kubectl apply --dry-run=server -f scoped-webhook.yaml', 'kubectl apply -f scoped-webhook.yaml', 'kubectl rollout status -n policy deployment/policy-check', 'kubectl get events -n policy --sort-by=.lastTimestamp', 'kubectl auth can-i update validatingwebhookconfigurations --as=system:serviceaccount:policy:recovery', 'kubectl logs -n policy deploy/policy-check --since=10m']),
    runbook: [{ title: 'Tìm phạm vi ảnh hưởng', note: "Đọc loại lỗi, selector/rules và endpoint; phân biệt policy deny hợp lệ với lỗi gọi webhook.", code: 'runbook.sh:1-3' }, { title: 'Thực hiện đường recovery', note: "Áp policy scope hẹp bằng tài khoản recovery được kiểm soát, sửa certificate/endpoint và xác minh resource bắt buộc vẫn fail-closed.", code: 'runbook.sh:4-6' }, { title: 'Thử tự phục hồi', note: "Ngắt webhook trong staging, thử resource bình thường, resource bắt buộc và rollout chính webhook; kiểm audit.", code: 'runbook.sh:7-9' }],
    fault: 'Webhook endpoint không gọi được do certificate hết hạn', rollback: "Dùng quyền recovery đã được cấp để về cấu hình tốt; không chuyển tất cả failure Policy Ignore lâu dài và không mở ngoại lệ tenant tự gắn label.",
    verification: ['Object vi phạm policy không được admit.', 'Resource ngoài phạm vi không lệ thuộc webhook.', "Recovery operator có quyền vừa đủ và mọi thay đổi được audit."], followUp: "Đánh giá chuyển các rule đơn giản sang admission policy nội bộ để giảm phụ thuộc network.",
    assess: ({ strategy, load, fault }) => {
      const rate = 20 * load, protectedRate = rate * 0.6, blocked = fault ? (strategy === 0 ? rate : strategy === 2 ? protectedRate : 0) : 0;
      const unchecked = fault && strategy === 1 ? protectedRate : 0, recovery = !fault || strategy !== 0;
      return { metrics: [m('Thay đổi bị chặn', blocked, '/s'), m('Object bỏ qua policy', unchecked, '/s', 0), m('Ngoài phạm vi vẫn chạy', fault && strategy === 0 ? 0 : rate * 0.4, '/s'), m('Đường recovery dùng được', recovery ? 1 : 0, 'đường', 1, true)], invariantHolds: unchecked === 0 && recovery,
        outcome: " Khi webhook hỏng, chặn " + finite(blocked) + " thay đổi/s và cho " + finite(unchecked) + " object/s chưa kiểm; recovery " + (recovery ? 'còn đường.' : 'bị vòng phụ thuộc chặn.') };
    },
    review: { prompt: 'Policy kiểm image là bắt buộc. Dòng nào cho object đi qua khi webhook bảo mật không gọi được?', lines: ['webhooks:', '- name: image.policy.example', '  failurePolicy: Ignore', '  timeoutSeconds: 3', '  admissionReviewVersions: [v1]', '  sideEffects: None', '  rules:', '  - operations: [CREATE]'], bugs: [{ line: 3, why: 'Ignore cho qua lỗi gọi webhook, trái yêu cầu không bỏ kiểm image; cần phạm vi hẹp và recovery riêng.' }], explain: "Fail-open có thể đúng cho policy tư vấn, nhưng không đúng hợp đồng bảo mật bắt buộc đã nêu." },
    estimate: { prompt: "20 admission request/s, 60% thuộc policy bắt buộc. Webhook lỗi 10 phút và fail-open. Bao nhiêu object thuộc phạm vi đi qua chưa kiểm?", answer: 7200, unit: 'object', solution: "20×0,6×600=7.200 object; không đồng nghĩa tất cả đều là object độc hại." },
    signals: [{ text: "Admission deny khác lỗi không gọi được webhook.", correct: true, why: "Policy hợp lệ từ chối khác network/TLS failure." }, { text: "failurePolicy=Ignore luôn giữ nguyên bảo mật.", correct: false, why: 'Có thể bỏ qua kiểm bắt buộc khi webhook lỗi.' }, { text: "Recovery path cũng là một phần thiết kế policy.", correct: true, why: 'Phải sửa được thành phần policy khi chính nó hỏng.' }, { text: "Mọi tenant nên được tự gắn label bypass.", correct: false, why: "Ngoại lệ trở thành cách vượt policy." }],
    references: [{ title: 'Kubernetes dynamic admission control', url: 'https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/' }],
  },
  {
    id: 'ops-node-disk-pressure', order: 1073, group: 'infra', level: 'Senior',
    title: 'Node còn CPU nhưng pod bị Evicted vì ephemeral storage', short: 'Node disk pressure',
    summary: 'Tính writable layer, log và image trên node; đặt budget ephemeral storage và điều tra file đã xoá còn bị giữ.',
    context: "Worker giải nén file trong /tmp, lỗi cleanup giữ mỗi job 150 MiB. Node root disk chỉ còn 10 GiB trước ngưỡng eviction; pod mới liên tục bị Evicted.",
    invariant: "Trong cửa sổ một giờ, dung lượng tăng không vượt headroom thực đã cấp cho phương án đang chọn; dữ liệu cần giữ không nằm trên ephemeral storage không có hợp đồng.",
    assumptions: ["Cơ sở 60 job/giờ, mỗi job tạo 150 MiB tạm và 10 MiB log.", "Cleanup đúng chỉ giữ tạm của 4 job đồng thời; rotation giữ 200 MiB log tối đa.", "Tiêm lỗi: kích thước file tạm tăng gấp 3; tăng disk cho 24 GiB headroom là phương án capacity, không sửa leak."],
    systems: ['Import worker', 'Writable layer', 'Node filesystem', 'Kubelet eviction'],
    evidence: [
      { source: 'Pod status', observation: "Reason=Evicted, message ephemeral-storage, không phải OOMKilled.", interpretation: "Tài nguyên cạn là disk node/container, không phải heap." },
      { source: 'Disk inventory', observation: "/tmp tăng theo số job đã kết thúc, log không rotate.", interpretation: "Dữ liệu có thể xoá nên phải có cleanup và trần." },
      { source: 'df versus du', observation: "df cao hơn du hàng GiB, lsof +L1 thấy download đã unlink.", interpretation: "File đã xoá vẫn chiếm disk nếu process còn giữ fd." },
    ], diagnosis: "Ephemeral storage là budget vận hành, không phải kho vô hạn. Giới hạn temp/log, cleanup mọi đường thoát và đo lại bằng df/lsof; không xoá trực tiếp file trong runtime directory.",
    strategies: [
      { name: "Thêm 24 GiB headroom", mechanism: "Tăng disk nhưng giữ mọi file tạm/log trong một giờ.", tradeoff: "Mua tạm thời gian, leak vẫn tăng theo thời gian." },
        { name: "Cleanup và quota tạm", mechanism: "Giữ tối đa 4 job tạm và 200 MiB log, đặt request/limit ephemeral storage phù hợp.", tradeoff: "Cần thử abort/crash và xoá theo vòng đời job; job lớn cần hợp đồng storage khác." },
      { name: "Chỉ rotate log", mechanism: "Giữ mọi file tạm, giới hạn log 200 MiB.", tradeoff: "Giảm noise log nhưng không sửa nguồn temp chính." },
    ], recommended: 1,
    code: shell(['kubectl describe node worker-a', 'kubectl get pods -A --field-selector=status.phase=Failed', 'df -h /var/lib/kubelet /var/log', 'sudo lsof +L1', 'kubectl apply -f import-storage-budget.yaml', 'kubectl rollout status -n jobs deployment/importer', 'kubectl logs -n jobs deploy/importer --since=10m', 'df -h /var/lib/kubelet /var/log', 'sudo lsof +L1']),
    runbook: [{ title: "Đọc đúng eviction reason", note: "Đối chiếu pod message, node condition, df/du và file đã unlink; không quy hết cho OOM.", code: 'runbook.sh:1-4' }, { title: "Đặt budget và cleanup", note: "Cấp ephemeral request/limit từ số đo, temp dir theo job và cleanup ở abort; không dọn thư mục runtime bằng lệnh xoá thô.", code: 'runbook.sh:5-6' }, { title: "Lặp file lớn và huỷ job", note: "Theo dõi disk peak, fd giữ file đã xoá và lặp một giờ để thấy đáy ổn định.", code: 'runbook.sh:7-9' }],
    fault: "File tạm mỗi job tăng từ 150 lên 450 MiB", rollback: "Nếu quota làm job hợp lệ bị cắt, giảm concurrency và route file lớn sang volume có budget riêng; giữ cleanup và tạm ngừng nhận job khi headroom thấp.",
    verification: ["Temp giảm sau job hoàn thành/abort.", "Không còn fd giữ file đã unlink tăng đều.", "Node không DiskPressure trong cửa sổ thử."], followUp: "Tách image filesystem và node filesystem nếu runtime hỗ trợ; đo tác động image pull burst trên headroom.",
    assess: ({ strategy, load, fault }) => {
      const jobs = 60 * load, temp = 150 * (fault ? 3 : 1), needed = strategy === 1 ? 4 * temp + 200 : jobs * temp + (strategy === 2 ? 200 : jobs * 10);
      const headroom = strategy === 0 ? 24 * 1024 : 10 * 1024;
      return { metrics: [m("Disk cần trong cửa sổ", needed, 'MiB', headroom), m("Headroom đã cấp", headroom, 'MiB'), m("File tạm mỗi job", temp, 'MiB'), m("Job mỗi giờ", jobs, 'job')], invariantHolds: needed <= headroom,
        outcome: " Cần " + finite(needed) + " MiB so với " + headroom + " MiB headroom; cleanup đúng giữ peak theo concurrency thay vì tổng job đã chạy." };
    },
    review: { prompt: "Job có tạo file tạm. Dòng nào bỏ cleanup khi một nhánh thất bại?", lines: ['const dir = await makeJobTempDir(job.id);', 'const input = await downloadTo(dir);', 'if (!isValid(input)) return rejectJob();', 'await processFile(input);', 'await removeJobTempDir(dir);', 'return completeJob();'], bugs: [{ line: 3, why: "Return trước cleanup giữ temp dir của job đã kết thúc; dùng finally/guard theo vòng đời job." }], explain: "Không giải quyết leak chỉ bằng thêm disk; test validation failure, client abort và process crash." },
    estimate: { prompt: "60 job/giờ, mỗi job 150 MiB tạm+10 MiBlog, không cleanup. Cần bao nhiêu MiB trong một giờ?", answer: 9600, unit: 'MiB', solution: "60×(150+10)=9.600 MiB; chưa tính ảnh container/overhead." },
    signals: [{ text: "Ephemeral storage eviction khác OOMkill.", correct: true, why: "Khác resource và khác dấu vết." }, { text: "Unlink file luôn giảm disk ngay.", correct: false, why: "Fd còn mở có thể giữ nội dung." }, { text: "Temp budget phải đi theo concurrency và kích thước file.", correct: true, why: "Peak phụ thuộc số job đang chạy." }, { text: "Xoá trực tiếp runtime directory là runbook chuẩn.", correct: false, why: "Có thể làm hỏng trạng thái container runtime." }],
    references: [{ title: 'Kubernetes node-pressure eviction', url: 'https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/' }, { title: 'Kubernetes container garbage collection', url: 'https://kubernetes.io/docs/concepts/architecture/garbage-collection/' }],
  },
  {
    id: 'ops-workload-token', order: 1074, group: 'infra', level: 'Senior',
    title: 'Token service account hết hạn nhưng ứng dụng vẫn cache bản cũ', short: 'Workload token',
    summary: 'Dùng projected token có audience, reload credential theo vòng đời và giảm quyền Kubernetes API cho workload.',
    context: "Worker dùng token service account để gọi API. Kubelet thay projected token định kỳ nhưng code chỉ đọc file một lần; sau khi hết hạn mọi lệnh gọi API trả 401.",
    invariant: "Workload chỉ dùng token còn hạn, đúng audience và quyền tối thiểu; không phát hành token không hết hạn để chữa tạm.",
    assumptions: ["Có 50 worker×tải, mỗi worker 1 API call/s.", "Token TTL 60 phút, client reload mỗi 10 phút; request đo ở phút 70.", "Tiêm lỗi: token file không đổi trong 80 phút, refresh phải fail-closed và báo cảnh báo thay vì dùng credential hết hạn."],
    systems: ["Projected token", "Credential loader", "Kubernetes API", "RBAC policy"],
    evidence: [
      { source: 'Token metadata', observation: "File mtime đã đổi nhưng client vẫn gửi token exp ở phút 60.", interpretation: "File được thay nhưng process cache chuỗi cũ." },
      { source: 'API auth errors', observation: "401 tăng đồng loạt sau TTL; RBAC 403 không tăng.", interpretation: "Đây là xác thực/credential lifecycle, không phải thiếu quyền RBAC." },
      { source: 'Pod spec', observation: "Worker chỉ cần đọc ConfigMap nhưng dùng cluster-admin.", interpretation: "Sửa reload không thay thế việc giảm quyền." },
    ], diagnosis: "Credential ngắn hạn cần loader biết reload và audience. Dùng thư viện client hỗ trợ token file, kèm fail-closed trước hết hạn và alert rotation lỗi; không dump JWT ra logs.",
    strategies: [
      { name: "Projected token và reload", mechanism: "Dùng token có audience, loader đọc file mới, trước hết hạn nếu không refresh được thì dừng API call và alert.", tradeoff: "Có thể tạm dừng worker khi issuer/rotation hỏng nhưng không dùng credential sai vòng đời." },
      { name: "Cache token lúc khởi động", mechanism: "Đọc token file một lần và giữ chuỗi trong RAM.", tradeoff: "Đơn giản nhưng hỏng sau TTL dù file đã được rotation." },
      { name: "Token static dài hạn", mechanism: "Dùng token tĩnh 30 ngày và quyền rộng để tránh lỗi rotation.", tradeoff: "Ít lỗi expiry trong thử ngắn nhưng tăng thời gian lộ quyền và vi phạm yêu cầu credential ngắn hạn." },
    ], recommended: 0,
    code: shell(['kubectl get pod -n jobs worker-0 -o yaml', 'kubectl auth can-i get configmaps --as=system:serviceaccount:jobs:worker -n jobs', 'kubectl auth can-i delete secrets --as=system:serviceaccount:jobs:worker -n jobs', 'kubectl apply --dry-run=server -f projected-token-worker.yaml', 'kubectl apply -f projected-token-worker.yaml', 'kubectl rollout status -n jobs deployment/worker', 'kubectl logs -n jobs deploy/worker --since=80m', 'kubectl get events -n jobs --sort-by=.lastTimestamp', 'kubectl auth can-i get configmaps --as=system:serviceaccount:jobs:worker -n jobs']),
    runbook: [{ title: "Kiểm vòng đời và quyền", note: "Xem projected volume/audience và can-i; chỉ ghi TTL/version metadata, không in token.", code: 'runbook.sh:1-3' }, { title: "Deploy loader hỗ trợ reload", note: "Client dùng token file/callback đúng chuẩn và RBAC chỉ đọc ConfigMap cần thiết; canary qua hơn một TTL.", code: 'runbook.sh:4-6' }, { title: "Thử rotation hỏng", note: "Xác minh worker ngừng request trước khi dùng token hết hạn và cảnh báo rõ; thử quyền bị cấm phải 403.", code: 'runbook.sh:7-9' }],
    fault: "Projected token không refresh được trong 80 phút", rollback: "Nếu client mới reload lỗi, quay lui loader đã kiểm chứng và dừng việc cần API một cách rõ ràng; không tạo token không hết hạn hoặc cấp cluster-admin.",
    verification: ["Canary chạy lâu hơn hai TTL và vẫn xác thực đúng.", "Denied operation vẫn 403 theo RBAC.", "Refresh failure tạo cảnh báo và dừng call trước expiry."], followUp: "Thử token có audience khác và chứng minh API đúng phải từ chối, không lẫn 401 với 403.",
    assess: ({ strategy, load, fault }) => {
      const workers = Math.ceil(50 * load), staleCalls = strategy === 1 || (fault && strategy !== 2) ? workers : 0;
      const attemptedStale = strategy === 0 ? 0 : staleCalls, paused = strategy === 0 && fault ? workers : 0, lifetime = strategy === 2 ? 43200 : 60;
      return { metrics: [m("Call bằng token hết hạn", attemptedStale, '/s', 0), m("Worker đang tạm dừng", paused, 'worker'), m("TTL credential", lifetime, 'phút', 60), m("Worker cần gọi API", workers, 'worker')], invariantHolds: attemptedStale === 0 && lifetime <= 60,
        outcome: " Ở phút 70, " + attemptedStale + " call/s dùng token hết hạn; " + paused + " worker tạm dừng để fail-closed khi refresh hỏng." };
    },
    review: { prompt: "Projected token được kubelet rotation. Dòng nào làm process không bao giờ reload?", lines: ['const token = readFileSync(tokenPath, "utf8");', 'setInterval(async () => {', '  await apiCall({', '    authorization: "Bearer " + token,', '  });', '}, 1000);'], bugs: [{ line: 1, why: "Chỉ đọc token một lần, lần rotation file kế tiếp không đổi chuỗi trong RAM; cần dùng loader hỗ trợ reload." }], explain: "Đọc mỗi call cũng cần bộ đệm/error handling hợp lý; ưu tiên thư viện client đúng vòng đời thay vì token static." },
    estimate: { prompt: "50 worker, mỗi worker 1 call/s, dùng token hết hạn trong 10 phút. Bao nhiêu call có thể bị 401 nếu không fail-closed?", answer: 30000, unit: 'call', solution: "50×1×600=30.000 call." },
    signals: [{ text: "Rotation file không tự sửa chuỗi token cache trong RAM.", correct: true, why: "Client phải có đường reload." }, { text: "401 và 403 luôn cùng nguyên nhân.", correct: false, why: "401 liên quan xác thực, 403 thường quyền không đủ." }, { text: "Audience giới hạn nơi token được dùng.", correct: true, why: "Bên nhận phải xác minh audience phù hợp." }, { text: "Cấp cluster-admin sửa lỗi token hết hạn.", correct: false, why: "Quyền rộng không làm credential hết hạn hợp lệ." }],
    references: [{ title: 'Kubernetes service account projected tokens', url: 'https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/' }],
  },
];
