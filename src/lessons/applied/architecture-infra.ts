import type { CodeFile } from '../../engine/types';
import { finite, type AppliedCase, type CaseMetric } from './types';

const m = (label: string, value: number, unit: string, target?: number, minimum = false): CaseMetric =>
  ({ label, value: finite(value), unit, ...(target === undefined ? {} : { target, minimum }) });
const shell = (lines: string[]): CodeFile[] => [
  { name: 'runbook.sh', lang: 'shell', source: lines.join('\n'), caption: 'Lệnh quan sát và triển khai mẫu trong môi trường diễn tập đã được chuẩn bị' },
];

export const ARCH_INFRA_CASES: AppliedCase[] = [
  {
    id: 'arch-erasure-repair-budget', order: 1093, group: 'architecture', level: 'Senior',
    title: 'Erasure coding tiết kiệm disk nhưng repair ăn hết mạng', short: 'Erasure repair budget',
    summary: 'So dung lượng replication với Reed–Solomon và tính băng thông đọc để tái tạo một fragment bị mất.',
    context: 'Kho ảnh 50 TiB muốn đổi replication ba bản sang EC 6+3. Sau một đĩa lỗi, foreground read chậm vì repair phải đọc nhiều fragment từ các node khác.',
    invariant: 'Dung lượng vật lý không vượt 100 TiB và repair một nhóm fragment hoàn thành trong 60 giây ở băng thông đã dành riêng.',
    assumptions: ["Dữ liệu logic cơ sở 50 TiB × tải; replication ba bản có hệ số 3, EC 6+3 có hệ số 1,5.", 'Fragment cần tái tạo là 2 GiB; mô hình Reed–Solomon thông thường đọc đủ 6 fragment, không áp dụng cho mọi mã local-repair.', 'Băng thông dành riêng là 100 hoặc 400 MiB/s; tải nhân số công việc repair tương đương. Tiêm lỗi: phải repair hai fragment đồng thời. Bỏ qua CPU và ghi đĩa, nên đây là cận dưới thời gian.'],
    systems: ['Object data', 'EC placement', 'Repair reads', 'Foreground traffic'],
    evidence: [
      { source: 'Repair network', observation: 'Một fragment 2 GiB bị mất kéo theo khoảng 12 GiB dữ liệu đọc để tái tạo.', interpretation: 'Hệ số tiết kiệm disk không mô tả khuếch đại I/O khi phục hồi.' },
      { source: 'Foreground p99', observation: 'Read latency tăng đúng lúc recovery workers chạy.', interpretation: 'Repair và request người dùng đang tranh cùng băng thông.' },
      { source: 'Failure-domain map', observation: 'Một số fragment cùng nằm trên một host.', interpretation: 'Số parity không tự bảo vệ nếu placement gom nhiều fragment vào cùng vùng lỗi.' },
    ], diagnosis: 'EC là đánh đổi giữa dung lượng, CPU, băng thông và thời gian ở trạng thái suy giảm. Phải cấp riêng ngân sách recovery và đặt fragment theo failure domain, rồi diễn tập mất node.',
    strategies: [
      { name: 'Replication ba bản', mechanism: 'Khôi phục một bản 2 GiB bằng đọc một bản khỏe, với 100 MiB/s dành riêng.', tradeoff: 'Repair ít đọc hơn nhưng cần ba lần dung lượng logic; phù hợp tập dữ liệu nhỏ hoặc yêu cầu latency cao.' },
      { name: "EC 6+3, recovery 100", mechanism: 'Dùng EC và 100 MiB/s cho sáu fragment đọc lại.', tradeoff: 'Giảm disk nhưng repair lâu, kéo dài cửa sổ rủi ro nếu thêm lỗi xảy ra.' },
      { name: "EC 6+3, recovery 400", mechanism: 'Dùng EC và dành 400 MiB/s thực cho recovery, tách headroom khỏi traffic chính.', tradeoff: "Tốn mạng và cần kiểm foreground p99; không thể chỉ tăng concurrency nếu uplink không đủ." },
    ], recommended: 2,
    code: shell(['ceph -s', 'ceph osd tree', 'ceph osd erasure-code-profile get photos-6-3', 'ceph osd pool get photos crush_rule', 'ceph osd pool stats photos', 'ceph health detail', 'ceph -s', 'ceph osd perf', 'ceph osd pool stats photos']),
    runbook: [{ title: 'Đọc layout và recovery', note: 'Xác nhận k/m, failure domain và số byte recovery thực; không coi cấu hình profile là bằng chứng placement đã đúng.', code: 'runbook.sh:1-3' }, { title: 'Cấp ngân sách có đo', note: 'Đo uplink, disk, foreground SLO rồi cấu hình recovery theo phiên bản storage đang dùng; lệnh quan sát xác nhận rule và tải pool.', code: 'runbook.sh:4-6' }, { title: 'Diễn tập hai repair', note: "Mất node trong staging, đo cả thời gian repair và foreground p99; so với cận dưới mô hình.", code: 'runbook.sh:7-9' }],
    fault: 'Hai fragment cần repair đồng thời', rollback: 'Giảm recovery concurrency nếu foreground vi phạm SLO, nhưng ghi nhận thời gian suy giảm kéo dài. Chuyển profile EC thường cần pool mới và di chuyển dữ liệu, không sửa k/m tại chỗ tùy tiện.',
    verification: ['Số fragment trên mỗi failure domain đúng thiết kế.', "Thời gian repair đo được và foreground p99 cùng đạt yêu cầu.", 'Network headroom tồn tại lúc mất thêm một node.'],
    followUp: 'Bổ sung bottleneck CPU decode và disk ghi; thời gian thực phải lấy giới hạn chậm nhất, không chỉ network.',
    assess: ({ strategy, load, fault }) => {
      const stored = 50 * load * (strategy === 0 ? 3 : 1.5), reads = 2048 * (strategy === 0 ? 1 : 6) * load * (fault ? 2 : 1);
      const bandwidth = strategy === 2 ? 400 : 100, seconds = reads / bandwidth;
      return { metrics: [m('Disk vật lý', stored, 'TiB', 100), m('Dữ liệu repair phải đọc', reads, 'MiB'), m('Băng thông dành riêng', bandwidth, 'MiB/s'), m('Cận dưới repair', seconds, 's', 60)], invariantHolds: stored <= 100 && seconds <= 60,
        outcome: " Cần đọc " + finite(reads) + ' MiB qua ' + bandwidth + ' MiB/s, tối thiểu ' + finite(seconds) + ' giây; dung lượng vật lý ' + finite(stored) + ' TiB.' };
    },
    review: { prompt: 'Thiết kế EC cần chịu mất một host. Dòng nào có thể đặt nhiều fragment của cùng stripe lên một host?', lines: ['k: 6', 'm: 3', 'fragment_mib: 2048', 'failure_domain: osd', 'host_count: 12', 'recovery_reserved_mib_s: 400', 'foreground_slo_ms: 150'], bugs: [{ line: 4, why: 'Tách theo OSD không bảo đảm tách theo host; một host có thể chứa nhiều OSD và làm mất nhiều fragment cùng lúc.' }], explain: 'Đây là hợp đồng thiết kế cho bài tập; cần đối chiếu rule placement thực, không chỉ số parity.' },
    estimate: { prompt: 'EC 6+3, một fragment 2 GiB bị mất. Giả định phải đọc 6 fragment đầy đủ. Tổng dữ liệu đọc là bao nhiêu GiB?', answer: 12, unit: 'GiB', solution: '6 × 2 = 12 GiB đọc, chưa tính 2 GiB ghi lại và overhead giao thức.' },
    signals: [{ text: "EC 6+3 có hệ số dung lượng lý tưởng 1,5.", correct: true, why: "(6+3)/6=1,5, chưa tính metadata." }, { text: 'Một fragment mất luôn chỉ cần đọc một fragment khác.', correct: false, why: 'Reed–Solomon thông thường cần đủ dữ liệu từ nhiều fragment.' }, { text: 'Placement quyết định lỗi host làm mất bao nhiêu fragment.', correct: true, why: 'Failure domain phải khớp loại lỗi muốn chịu.' }, { text: 'Tăng recovery worker tự tăng băng thông vật lý.', correct: false, why: 'Uplink vẫn hữu hạn và có thể tranh foreground.' }],
    references: [{ title: 'Ceph erasure coding and failure domains', url: 'https://docs.ceph.com/en/latest/rados/operations/erasure-code/' }],
  },
  {
    id: 'arch-cross-shard-backup', order: 1094, group: 'architecture', level: 'Senior',
    title: 'Hai bản dump đều hợp lệ nhưng restore lệch sổ cái', short: 'Cross-shard backup',
    summary: 'Phân biệt snapshot nhất quán trong một database với một điểm cắt nghiệp vụ chung qua nhiều shard.',
    context: "Chuyển tiền ghi debit ở shard A và credit ở shard B theo quyết định giao dịch chung. Backup độc lập lúc khác nhau làm restore có debit mà thiếu credit dù từng pg_dump đều hợp lệ.",
    invariant: "Bản backup được công bố phải chứa cùng tập giao dịch đã hoàn tất trên mọi shard; thời gian ngừng ghi không quá 120 giây.",
    assumptions: ["Có 200 giao dịch xuyên shard/s × tải; snapshot độc lập lệch 6 giây.", 'Ứng dụng có endpoint quản trị freeze mọi writer bằng fencing và đợi toàn bộ giao dịch đang chạy hoàn tất. Đây là hợp đồng ứng dụng, không phải tính năng tự có của pg_dump.', "Dump tuần tự cần 90 giây × tải; tiêm lỗi làm một shard chậm thêm 90 giây. Ngân sách pause 120 giây."],
    systems: ['Global transaction', 'ShardA debit', 'ShardB credit', 'Backup manifest'],
    evidence: [
      { source: 'Restore reconciliation', observation: 'Có transaction ID hiện debit mà không có credit tương ứng.', interpretation: 'Tính đúng từng file không đủ bảo đảm cut nghiệp vụ chung.' },
      { source: 'Backup timestamps', observation: "Snapshot A và snapshot B khác nhau 6 giây.", interpretation: 'Có cửa sổ chứa giao dịch xuyên hai shard.' },
      { source: 'Writer inventory', observation: 'Cron và admin tool vẫn ghi khi API được đặt maintenance.', interpretation: 'Pause riêng ingress không fence được mọi writer.' },
    ], diagnosis: 'Một pg_dump tự nhất quán trong database nó đọc; không tạo snapshot toàn hệ thống cho các database độc lập. Cần barrier toàn writer hoặc cơ chế backup phân tán có hợp đồng điểm cắt chung đã chứng minh.',
    strategies: [
      { name: 'Dump shard độc lập khi live', mechanism: 'Giữ writer hoạt động, lấy snapshot mỗi shard lúc riêng.', tradeoff: 'Không pause ghi nhưng có thể lệch quyết định giao dịch khi restore.' },
      { name: "Freeze, drain rồi dump", mechanism: 'Fence mọi writer, đợi giao dịch hoàn tất, giữ freeze trong suốt các dump và ghi manifest kiểm chứng.', tradeoff: 'Đơn giản để chứng minh consistency, trả giá bằng thời gian ngừng ghi; dừng công bố nếu quá budget.' },
      { name: 'Pause riêng API', mechanism: "Chặn API nhưng cron/admin writer vẫn chạy với 20% tốc độ nền.", tradeoff: 'Giảm tác động nhưng không phải global barrier; vẫn có giao dịch lọt qua cut.' },
    ], recommended: 1,
    code: shell(['set -eu', 'admin=https://admin.example.test/backup', 'run_id=$(uuidgen)', 'cleanup() { status=$?; trap - EXIT; if ! curl -fsS -X POST "$admin/unfreeze-all-writers?run_id=$run_id"; then echo "Unfreeze failed: operator recovery required" >&2; status=1; fi; exit "$status"; }', 'trap cleanup EXIT', 'curl -fsS -X POST "$admin/freeze-all-writers?run_id=$run_id" -o barrier.json', 'jq -e --arg run "$run_id" \' .run_id == $run and .writers_fenced == true and .inflight_transactions == 0 \' barrier.json >/dev/null', 'pg_dump -h shard-a -d bank_a -Fc -f shard-a.dump', 'pg_dump -h shard-b -d bank_b -Fc -f shard-b.dump', 'pg_restore --list shard-a.dump', 'pg_restore --list shard-b.dump', 'sha256sum shard-a.dump shard-b.dump > backup.sha256']),
    runbook: [{ title: 'Lấy global barrier', note: 'Endpoint mẫu có run_id riêng, unfreeze idempotent theo đúng run; phải fence cron/admin và drain giao dịch. set -e chặn dump nếu curl hoặc jq không xác nhận đủ điều kiện.', code: 'runbook.sh:1-7' }, { title: 'Giữ freeze qua điểm cắt', note: 'Giữ freeze suốt hai dump. Trap luôn gọi unfreeze khi thành công hoặc lỗi; controller phải có timeout/recovery riêng cho trường hợp process bị SIGKILL hoặc mất máy.', code: 'runbook.sh:8-9' }, { title: 'Xác minh và mở ghi', note: 'Kiểm cả hai dump và checksum. Chỉ công bố manifest sau khi script thành công và controller xác nhận đã unfreeze; nếu cleanup thất bại phải báo operator, rồi restore và đối soát riêng.', code: 'runbook.sh:10-12' }],
    fault: "Một shard làm backup chậm thêm 90 giây", rollback: "Nếu pause vượt 120 giây, đánh dấu lượt backup không đạt hợp đồng, bỏ công bố manifest và unfreeze qua runbook đã audit. Không gọi tập file lệch cut là backup hoàn tất.",
    verification: ['Restore vào môi trường cô lập và đối soát transaction ID qua shard.', 'Manifest ghi barrier, checksum, schema version và mọi shard bắt buộc.', 'Thử writer cron/admin trong lúc freeze để chứng minh fencing.'], followUp: 'Thiết kế chụp snapshot từng shard dưới một barrier ngắn rồi dump về sau; chỉ rõ session snapshot nào phải sống tới lúc import xong.',
    assess: ({ strategy, load, fault }) => {
      const rate = 200 * load, seconds = 90 * load + (fault ? 90 : 0), pause = strategy === 1 ? seconds : strategy === 2 ? 10 : 0;
      const unmatched = strategy === 1 ? 0 : rate * 6 * (strategy === 2 ? 0.2 : 1);
      return { metrics: [m('Giao dịch lệch cut', unmatched, 'txn', 0), m('Pause ghi', pause, 's', 120), m('Thời gian dump', seconds, 's'), m('Giao dịch xuyên shard', rate, 'txn/s')], invariantHolds: unmatched === 0 && pause <= 120,
        outcome: " Ước " + finite(unmatched) + " giao dịch nằm giữa hai cut; pause ghi " + finite(pause) + " giây. Backup chỉ được công bố khi cả consistency và budget cùng đạt." };
    },
    review: { prompt: "Backup cần global cut nhưng có writer cron. Đánh dấu bước chưa đủ để fence mọi nguồn ghi.", lines: ['steps:', '  - block_ingress: bank_api', '  - claim: all_writers_fenced', '  - dump: shard_a', '  - dump: shard_b', '  - publish: backup_manifest', '  - unblock_ingress: bank_api'], bugs: [{ line: 3, why: 'Không thể kết luận mọi writer đã bị fence chỉ từ việc chặn ingress; cron/admin và giao dịch đang chạy vẫn cần được xử lý.' }], explain: 'Mỗi database snapshot đúng riêng vẫn có thể sai nghiệp vụ khi ghép lại; cần barrier thật và restore reconciliation.' },
    estimate: { prompt: "200 giao dịch xuyên shard/s, snapshot lệch 6 giây. Ước bao nhiêu giao dịch có thể nằm giữa hai điểm cắt?", answer: 1200, unit: 'giao dịch', solution: "200×6=1.200 giao dịch ứng viên; số thực lệch còn phụ thuộc giao thức commit và thời điểm snapshot." },
    signals: [{ text: 'Dump nhất quán một database chưa bảo đảm global cut.', correct: true, why: 'Các database độc lập có snapshot khác nhau.' }, { text: 'Checksum đúng chứng minh sổ cái cân bằng.', correct: false, why: 'Checksum kiểm nội dung file, không kiểm bất biến xuyên shard.' }, { text: 'Barrier cần tính mọi writer và giao dịch đang chạy.', correct: true, why: 'Chặn API không chặn cron/admin.' }, { text: "Restore thử không cần khi mọi dump exit 0.", correct: false, why: 'Phải kiểm khả năng khôi phục và consistency nghiệp vụ.' }],
    references: [{ title: 'PostgreSQL dump consistency scope', url: 'https://www.postgresql.org/docs/current/backup-dump.html' }],
  },
  {
    id: 'arch-residency-failover', order: 1095, group: 'architecture', level: 'Senior',
    title: 'Failover có nhiều capacity nhưng vi phạm vùng xử lý đã cam kết', short: 'Residency routing',
    summary: 'Biến ràng buộc vùng dữ liệu trong hợp đồng thành routing, storage, backup và capacity gate khi failover.',
    context: "Một tenant đã ký hợp đồng chỉ xử lý và lưu dữ liệu trong hai region EU được chỉ định. Global failover có thể đưa request sang US rất nhanh nhưng không đáp ứng hợp đồng đó.",
    invariant: "Trong tải diễn tập, không xử lý/lưu tenant data ngoài hai region được phép và phải đủ capacity hợp lệ để phục vụ toàn bộ request.",
    assumptions: ['Đây là yêu cầu hợp đồng của tình huống, không suy ra nghĩa vụ pháp luật chung.', "Tải tenant cơ sở 3.000 RPS; region home có 4.000 RPS, region EU dự phòng có 2.500 hoặc 4.000 RPS tùy phương án.", "Tiêm lỗi: home mất hoàn toàn. Global fallback US có 3.000 RPS nhưng không thuộc allowlist; mọi log, backup và dependency chứa tenant data cũng phải tuân theo hợp đồng."],
    systems: ['Tenant policy', "Home EU", "Backup EU", 'Global router'],
    evidence: [
      { source: 'Tenant routing policy', observation: "Allowed regions chỉ có EU-A và EU-B.", interpretation: "Capacity ở US không được tính như capacity hợp lệ cho tenant này." },
      { source: 'Failover dry-run', observation: "Router dùng global default khi region home không healthy.", interpretation: 'Đường fallback có thể vượt ràng buộc dù đường chính đúng.' },
      { source: 'Dataflow inventory', observation: "Audit log exporter gửi sang bucket US.", interpretation: "Chỉ ghim API region chưa đủ cho toàn luồng dữ liệu." },
    ], diagnosis: "Residency policy phải đi theo tenant qua mọi hop, kể cả logs/backups, và routing phải fail-closed với region không hợp lệ. Load shedding giữ residency nhưng chưa đạt mục tiêu phục vụ đủ tải của bài; cần cấp thêm capacity hợp lệ.",
    strategies: [
      { name: "EU-only với dự phòng 2.500", mechanism: "Chỉ route hai region hợp lệ, giữ EU-B 2.500 RPS.", tradeoff: "Giữ residency nhưng khi home hỏng sẽ thiếu capacity ở tải 3.000 RPS." },
      { name: "Global fallback", mechanism: "Dùng EU-B trước, phần vượt đưa sang US.", tradeoff: "Tăng availability nhưng vi phạm hợp đồng khi chuyển tenant data ra ngoài allowlist." },
      { name: "EU-only và warm 4.000", mechanism: "Cấp EU-B 4.000 RPS, kiểm dataflow và backups cùng allowlist, router từ chối fallback ra ngoài.", tradeoff: "Tốn capacity dự phòng; khi tải vượt vẫn phải giảm tải hoặc đàm phán thay đổi hợp đồng trước khi mở region khác." },
    ], recommended: 2,
    code: shell(['kubectl --context=eu-a get configmap tenant-routing -n edge -o yaml', 'kubectl --context=eu-b get deployments -n api', 'kubectl --context=eu-b get resourcequota -A', 'kubectl --context=eu-b apply -f tenant-eu-capacity.yaml', 'kubectl --context=eu-b rollout status -n api deployment/api', 'kubectl --context=eu-b apply -f deny-global-fallback.yaml', 'kubectl --context=eu-b logs -n edge deploy/router --since=10m', 'kubectl --context=eu-b get configmap log-export-regions -n telemetry -o yaml', 'kubectl --context=eu-b get configmap backup-destinations -n backup -o yaml']),
    runbook: [{ title: "Lập allowlist và dependency", note: "Đọc hợp đồng tenant cụ thể, map nơi xử lý/lưu dữ liệu gồm telemetry/backups; nhờ chủ hợp đồng xác nhận ranh giới còn mơ hồ.", code: 'runbook.sh:1-3' }, { title: 'Warm capacity hợp lệ', note: "Cấp EU-B đủ tải, triển khai route fail-closed và thử home unhealthy; không tính US vào headroom.", code: 'runbook.sh:4-6' }, { title: 'Đối soát toàn luồng', note: "Dùng dữ liệu thử để kiểm region ở router/log/backup và xác minh không có telemetry xuất ngoài policy.", code: 'runbook.sh:7-9' }],
    fault: "Region home EU-A mất khả năng phục vụ", rollback: "Nếu dry-run phát hiện route hoặc log ra region không hợp lệ, dừng chuyển tải và chặn fallback đó; dùng degraded mode/load shedding trong region được phép.",
    verification: ["Request tenant không xuất hiện ở region ngoài allowlist.", "Backup/log destination tuân cùng hợp đồng.", "EU-B chịu đủ tải trong diễn tập mất home."], followUp: "Thêm tenant có allowlist khác để chứng minh policy không bị gắn cứng vào một tenant hoặc một default toàn cụm.",
    assess: ({ strategy, load, fault }) => {
      const rate = 3000 * load, allowedCapacity = fault ? (strategy === 2 ? 4000 : 2500) : 4000;
      const outside = strategy === 1 ? Math.min(3000, Math.max(0, rate - allowedCapacity)) : 0;
      const rejected = Math.max(0, rate - allowedCapacity - outside);
      return { metrics: [m('RPS ngoài allowlist', outside, 'RPS', 0), m('Capacity hợp lệ', allowedCapacity, 'RPS', rate, true), m('Request bị từ chối', rejected, 'RPS', 0), m('Tải tenant', rate, 'RPS')], invariantHolds: outside === 0 && rejected === 0,
        outcome: (outside === 0 ? 'Residency được giữ; ' : 'Residency bị vi phạm; ') + finite(outside) + ' RPS ngoài allowlist, ' + finite(rejected) + ' RPS phải từ chối. Capacity hợp lệ ' + allowedCapacity + ' RPS; ' + (rejected > 0 ? 'chưa đạt mục tiêu phục vụ toàn bộ tải.' : 'không thiếu capacity cho tải này.') };
    },
    review: { prompt: "Tenant chỉ được xử lý tại EU-A/EU-B. Dòng nào vượt hợp đồng khi home hỏng?", lines: ['tenant: acme', 'allowed_regions: [eu-a, eu-b]', 'home_region: eu-a', 'failover:', '  first: eu-b', '  on_capacity_exhausted: us-a', 'telemetry_policy: same_as_tenant'], bugs: [{ line: 6, why: "Fallback US không thuộc allowlist; capacity thiếu không tự cho phép thay đổi hợp đồng." }], explain: "Phải tính capacity hợp lệ và xử lý từ chối/degraded mode, cùng kiểm log/backups.", },
    estimate: { prompt: "Tải 3.000 RPS, region EU dự phòng 2.500 RPS, không được US fallback. Cần thêm bao nhiêu RPS warm capacity để chịu mất home?", answer: 500, unit: 'RPS', solution: "3.000−2.500=500 RPS, chưa tính headroom cho sự cố thứ hai." },
    signals: [{ text: "Capacity ngoài allowlist không tính cho tenant này.", correct: true, why: "Không đáp ứng ràng buộc hợp đồng đã nêu." }, { text: "Residency chỉ cần tính database region.", correct: false, why: "Processing, log, backup cũng có thể chứa tenant data." }, { text: "Fallback cũng phải đi qua policy tenant.", correct: true, why: "Đường khẩn cấp không tự miễn trừ." }, { text: "Bài này khẳng định mọi tenant đều phải dùng EU.", correct: false, why: "Chỉ là hợp đồng cụ thể của tình huống." }],
    references: [{ title: 'AWS Well-Architected: disaster recovery planning', url: 'https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/plan-for-disaster-recovery-dr.html' }],
  },
  {
    id: 'arch-session-timeline', order: 1096, group: 'architecture', level: 'Senior',
    title: 'LSN lớn hơn nhưng là timeline khác: giữ read-your-writes sau failover', short: 'Session timeline token',
    summary: 'Gắn watermark phiên với generation/timeline, xác minh dòng lịch sử chung và không coi LSN là timestamp toàn cục.',
    context: "Client đã nhận commit ở epoch 17 rồi đọc sau khi primary đổi sang epoch 18. Replica mới có số LSN lớn hơn nhưng thuộc nhánh không chứa commit đã được client xác nhận.",
    invariant: "Không trả 200 với dữ liệu cũ hơn commit đã xác nhận trong phiên; nếu không chứng minh được lịch sử, trả lỗi có thể xử lý thay vì bịa ra bảo đảm.",
    assumptions: ["Cơ sở 500 read/s sau ghi; 20% số read có session watermark cần kiểm.", "Phương án gate chờ replica cùng lineage thêm 0,2 giây × tải để áp dụng write. Đọc primary không có standby replay wait; bỏ qua network latency. Tiêm lỗi đổi epoch thiếu commit đã ack: gate trả retry ngay, không chờ replay một commit không có trên nhánh đó.", "Token được ký, chứa cluster generation, timeline/lineage và watermark; đây là hợp đồng ứng dụng. Không suy endpoint primary luôn chứa write sau async failover."],
    systems: ['Client session', 'Write watermark', 'Failover lineage', 'Read router'],
    evidence: [
      { source: 'Session token', observation: "Client giữ epoch 17 và watermark commit 1000.", interpretation: "Đây là bằng chứng client đã thấy commit, không thể bỏ khi chuyển region." },
      { source: 'Replica status', observation: "Replica quảng bá epoch 18, vị trí 1200 nhưng không có transaction ID đã ack.", interpretation: "So sánh số 1200≥1000 không chứng minh cùng dòng lịch sử." },
      { source: 'Promotion audit', observation: "Primary mới được chọn từ bản async thiếu cuối WAL.", interpretation: 'RYW không tạo lại dữ liệu đã mất; cần đối soát/recovery hoặc từ chối read có yêu cầu đó.' },
    ], diagnosis: "Watermark chỉ có nghĩa trong lineage đã xác minh. Token cần generation để ngăn việc so vị trí giữa restore/failover không tương thích; khi write thiếu, phải báo rõ thay vì trả stale 200.",
    strategies: [
      { name: 'Chỉ so số watermark', mechanism: "Chấp nhận replica khi số vị trí lớn hơn token mà không xét lineage.", tradeoff: 'Rẻ nhưng có thể trả stale sau fork lịch sử.' },
      { name: "Mọi read về primary", mechanism: "Bỏ replica, đọc primary đang được quảng bá.", tradeoff: "Giảm vấn đề lag cùng lineage nhưng không sửa commit bị thiếu sau async promotion." },
      { name: "Token có lineage và gate", mechanism: "Xác minh lineage/chứa commit; chờ replica cùng nhánh hoặc route bản đủ dữ liệu, không chứng minh được thì trả retry/status recovery.", tradeoff: "Có thể giảm availability cho phiên trong lúc failover; cần quy trình tìm lại commit và tham chiếu token an toàn." },
    ], recommended: 2,
    code: shell(['psql -h primary -d app -c "SELECT pg_current_wal_lsn();"', 'psql -h replica -d app -c "SELECT pg_last_wal_replay_lsn();"', 'psql -h replica -d app -c "SELECT pg_is_in_recovery();"', 'curl -fsS https://admin.example.test/cluster-lineage', 'curl -fsS https://admin.example.test/acknowledged-commit-status', 'curl -i -H "X-Session-Watermark: signed-test-token" https://api.example.test/account', 'psql -h primary -d app -c "SELECT application_name, replay_lsn FROM pg_stat_replication;"', 'curl -fsS https://admin.example.test/cluster-lineage', 'curl -i -H "X-Session-Watermark: signed-test-token" https://api.example.test/account']),
    runbook: [{ title: "Đọc vị trí trong đúng cluster", note: "Lấy LSN và recovery role nhưng không dùng chúng như bằng chứng lineage; endpoint quản trị mẫu phải tra promotion manifest và commit ledger.", code: 'runbook.sh:1-3' }, { title: 'Gate theo lịch sử', note: "Xác minh token ký và commit status, thử read có watermark sau promotion; không bỏ token để lỗi biến mất.", code: 'runbook.sh:4-6' }, { title: "Đối soát sau recovery", note: "Chỉ bỏ trạng thái retry khi đã chứng minh commit có trên lineage được phục vụ, kiểm tra đúng transaction ID.", code: 'runbook.sh:7-9' }],
    fault: "Epoch mới không chứa commit mà phiên đã nhận ack", rollback: "Dừng read có bảo đảm này bằng response rõ ràng, đối soát nguồn WAL/commit ledger; không promote lại nhánh cũ mà chưa fence writer và quyết định recovery.",
    verification: ["Cùng lineage chờ watermark đúng mới trả 200.", "Khác lineage thiếu commit không bị bỏ qua vì số LSN lớn hơn.", "Không làm mất watermark khi refresh session hoặc chuyển region."], followUp: "Thiết kế TTL token và kịch bản restore from backup: generation phải đổi khi watermark cũ không còn so được.",
    assess: ({ strategy, load, fault }) => {
      const reads = 500 * load, protectedReads = reads * 0.2, stale = fault && strategy !== 2 ? protectedReads : 0;
      const retry = fault && strategy === 2 ? protectedReads : 0, wait = strategy === 2 && !fault ? 0.2 * load : 0;
      return { metrics: [m("Stale read trả 200", stale, 'RPS', 0), m('Read phải retry', retry, 'RPS'), m("Chờ replica cùng lineage", wait, 's'), m("Read có watermark", protectedReads, 'RPS')], invariantHolds: stale === 0,
        outcome: finite(stale) + " RPS bị trả stale 200; " + finite(retry) + " RPS được giữ ở trạng thái retry vì không chứng minh được commit trên nhánh mới." };
    },
    review: { prompt: "Token có epoch nhưng router chỉ so vị trí. Dòng nào cho qua nhánh lịch sử không tương thích?", lines: ['const token = verifySignedSessionToken(header);', 'const status = await replica.status();', 'if (status.position >= token.position) {', '  return replica.readAccount();', '}', 'return retryAfterCatchup();'], bugs: [{ line: 3, why: "So vị trí số học không kiểm epoch/lineage hoặc commit containment, có thể trả 200 từ nhánh thiếu write đã ack." }], explain: "Ngay cả route primary cũng không phục hồi commit đã mất sau async failover; phải gắn consistency token với lịch sử đúng." },
    estimate: { prompt: "500 read/s, 20% read mang watermark. Sau đổi epoch, không chứng minh được write của các phiên này. Có bao nhiêu RPS nên retry thay vì trả stale 200?", answer: 100, unit: 'RPS', solution: "500×0,2=100 RPS. Đây là giảm availability có chủ đích để giữ hợp đồng phiên." },
    signals: [{ text: "LSN chỉ có ý nghĩa so sánh trong lineage đã xác minh.", correct: true, why: "Nhánh restore/promotion có thể không chứa cùng commit." }, { text: "Primary hiện tại luôn chứa mọi commit đã ack trước failover.", correct: false, why: "Async failover có thể mất cuối log." }, { text: "Token consistency không tạo lại dữ liệu đã mất.", correct: true, why: "Nó chỉ giúp xác định read có thể đáp ứng hợp đồng hay không." }, { text: "Xoá token là cách giữ read-your-writes.", correct: false, why: "Làm biến mất yêu cầu không đồng nghĩa với thực hiện nó." }],
    references: [{ title: 'PostgreSQL standby and replication guarantees', url: 'https://www.postgresql.org/docs/current/warm-standby.html' }, { title: 'PostgreSQL WAL timelines', url: 'https://www.postgresql.org/docs/current/continuous-archiving.html' }],
  },
  {
    id: 'arch-control-data-plane', order: 1097, group: 'architecture', level: 'Senior',
    title: 'Control plane mất kết nối nhưng data plane vẫn phải phục vụ an toàn', short: 'Config control plane',
    summary: 'Dùng phiên bản cấu hình, kiểm tra nguyên tử và last-known-good; không cho một bản config lỗi làm hỏng mọi gateway.',
    context: "Control plane đẩy route mới có tham chiếu cluster chưa tồn tại. Gateway cập nhật từng phần nên request vào route không hợp lệ; sau đó control plane mất kết nối khiến không quay lui được.",
    invariant: "Gateway chỉ activate một config snapshot đã validate đầy đủ; control plane đứt không được làm config đang phục vụ bị hỏng.",
    assumptions: ["Có 100 gateway×tải, làm tròn lên; rollout canary 5% trước khi mở rộng.", "Normal config hợp lệ, tiêm lỗi là snapshot mới tham chiếu một cluster không có.", "Ứng dụng cho phép last-known-good 15 phút cho route này, không áp dụng mù quáng cho revocation bảo mật; model không tính connection drain."],
    systems: ['Control plane', 'Config snapshot', 'Gateway canary', 'Serving data plane'],
    evidence: [
      { source: 'Gateway configdump', observation: "Route version v12 đã đổi nhưng cluster resources vẫn v11.", interpretation: "Chuyển đổi cấu hình thiếu sự đồng bộ/atomic activation." },
      { source: 'Canary request', observation: "5 gateway mới trả 503 cluster_not_found.", interpretation: "Có thể chặn blast radius trước khi push cả 100 gateway." },
      { source: 'Control plane status', observation: "Mất kết nối xDS nhưng config v11 trước vẫn đủ để route.", interpretation: "Data plane có thể tiếp tục phục vụ với last-known-good theo hợp đồng." },
    ], diagnosis: "Phân biệt config received, validated, activated và acknowledged. Giữ snapshot cũ, validate toàn bộ tham chiếu và activate nguyên tử; control plane failure không nên xoá cấu hình đã tốt.",
    strategies: [
      { name: "Áp từng resource ngay", mechanism: "Cập nhật route khi nhận được, trước khi cluster đủ.", tradeoff: "Ít trạng thái đệm nhưng có thể phát hành snapshot không hoàn chỉnh." },
      { name: "Atomic snapshot và canary", mechanism: "Validate version/schema/references, giữ last-known-good, thử 5% rồi ack gate bước tiếp.", tradeoff: "Rollout chậm hơn, cần quản lý rollback và freshness riêng cho từng loại config." },
      { name: "Validate nhưng push đồng loạt", mechanism: "Validate cú pháp nhưng không kiểm tham chiếu, đẩy 100% gateway.", tradeoff: "Nhanh hơn nhưng lỗi ý nghĩa config có blast radius lớn." },
    ], recommended: 1,
    code: shell(['curl -fsS http://localhost:9901/config_dump', 'curl -fsS http://localhost:9901/stats', 'kubectl logs -n edge deploy/control-plane --since=5m', 'envoy --mode validate -c candidate-bootstrap.yaml', 'kubectl apply -f config-canary-ring.yaml', 'kubectl rollout status -n edge deployment/gateway-canary', 'curl -fsS http://localhost:9901/config_dump', 'kubectl logs -n edge deploy/gateway-canary --since=5m', 'kubectl get configmap -n edge serving-config-version -o yaml']),
    runbook: [{ title: "So version thực đang phục vụ", note: "Config dump và ACK/NACK của data plane quan trọng hơn chỉ log push thành công ở control plane.", code: 'runbook.sh:1-3' }, { title: "Validate và canary", note: "Validate bootstrap không thay thế kiểm tra đủ tham chiếu xDS; canary được thử request thật rồi mới mở ring.", code: 'runbook.sh:4-6' }, { title: "Ngắt control plane", note: "Xác minh v11 vẫn sẵn trong hợp đồng freshness và v12 sai được NACK, không xoá cấu hình đang tốt.", code: 'runbook.sh:7-9' }],
    fault: "Snapshot mới tham chiếu cluster không tồn tại rồi control plane đứt", rollback: "Giữ last-known-good và dừng mở ring; không xoá cache snapshot khi mất kết nối. Với revocation policy hết hạn phải dùng fail-closed theo hợp đồng riêng.",
    verification: ["Gateway hiểu thống nhất version route/cluster đã activate.", "Bản config sai không vượt canary ring.", "Control plane đứt không làm lỗi request đang route bằng snapshot cũ hợp lệ."], followUp: "Thiết kế freshness khác nhau cho routing và security revocation; chỉ rõ khi nào phải fail-closed.",
    assess: ({ strategy, load, fault }) => {
      const gateways = Math.ceil(100 * load), touched = strategy === 1 ? Math.ceil(gateways * 0.05) : gateways;
      const invalidServing = fault && strategy !== 1 ? touched : 0, rejectedConfig = fault && strategy === 1 ? touched : 0;
      return { metrics: [m("Gateway config sai", invalidServing, 'gateway', 0), m("Canary được thử", touched, 'gateway'), m("Config bị NACK", rejectedConfig, 'gateway'), m("Snapshot cũ còn hợp lệ", fault && strategy === 1 ? 15 : 0, 'phút')], invariantHolds: invalidServing === 0,
        outcome: invalidServing + " gateway activate config lỗi; " + rejectedConfig + " gateway từ chối candidate và giữ snapshot cũ theo hợp đồng." };
    },
    review: { prompt: "Snapshot cần activate nguyên tử. Dòng nào phát hành route trước khi validate cluster references?", lines: ['candidate = parseSignedConfig(payload)', 'verifyVersion(candidate)', 'active.routes = candidate.routes', 'validateClusterReferences(candidate)', 'active.clusters = candidate.clusters', 'ack(candidate.version)'], bugs: [{ line: 3, why: "Sửa state phục vụ trước khi validate toàn bộ; validate fail là data plane đã chuyển sang trạng thái sai một phần." }], explain: "Validate và dựng snapshot ngoài luồng phục vụ, rồi atomic swap toàn bộ bản đã hợp lệ." },
    estimate: { prompt: "100 gateway, canary 5%, lỗi sai xảy ra ở mọi gateway được push. Có bao nhiêu gateway trong ring đầu cần test?", answer: 5, unit: 'gateway', solution: "100×0,05=5 gateway; gate không mở rộng khi canary fail." },
    signals: [{ text: "ACK/NACK data plane quan trọng hơn chỉ log đã push.", correct: true, why: "Push thành công không chứng minh config đã activate." }, { text: "Control plane đứt luôn phải xoá mọi route đang tốt.", correct: false, why: "Có thể phục vụ last-known-good theo freshness contract." }, { text: "Cú pháp đúng chưa chứng minh cluster references đủ.", correct: true, why: "Cần kiểm ý nghĩa và phụ thuộc tài nguyên." }, { text: "Mọi loại config đều cho phép cũ 15 phút.", correct: false, why: "Revocation/bảo mật có thể cần hợp đồng khác." }],
    references: [{ title: 'Envoy dynamic configuration architecture', url: 'https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/operations/dynamic_configuration' }],
  },
  {
    id: 'arch-global-quota-blocks', order: 1098, group: 'architecture', level: 'Senior',
    title: 'Cấp quota theo block để giảm round trip mà không nhân hạn mức toàn cầu', short: 'Global quota blocks',
    summary: 'Đặt trước allowance trong coordinator, tính credit còn kẹt và không cấp lại block chưa có bằng chứng an toàn.',
    context: "API có hạn mức toàn cầu 100.000 request/cửa sổ. Ba region muốn rate-limit cục bộ để không gọi coordinator cho mỗi request, nhưng ba local counter độc lập cho qua 300.000 request.",
    invariant: "Tổng allowance đã cấp từ coordinator không vượt 100.000 trong cửa sổ; block partition không được cấp lại cho region khác chỉ vì hết heartbeat.",
    assumptions: ["Ba region, tải cơ sở 6.000 request/s trong cửa sổ thử 10 giây; quota 100.000 request.", "Block 1.000 credit được coordinator trừ nguyên tử khỏi remaining trước khi cấp; region không còn credit phải dừng/chờ.", "Tiêm lỗi: partition sau khi ba region mỗi nơi giữ 1.000 credit chưa dùng; chỉ block đã cấp còn dùng được. Không reclaim credit không chứng minh chưa dùng."],
    systems: ['Global coordinator', "Region A credits", "Region B credits", "Region C credits"],
    evidence: [
      { source: 'Quota reconciliation', observation: "Mỗi region đếm dưới 100.000 nhưng tổng vượt quota.", interpretation: "Local counter đúng riêng không thực hiện hạn mức toàn cầu." },
      { source: 'Coordinator latency', observation: "Một request nghiệp vụ kèm một call counter qua region.", interpretation: "Cấp block có thể phân bổ dần chi phí gọi coordinator." },
      { source: 'Partition drill', observation: "Region mất kết nối vẫn còn 1.000 credit đã cấp.", interpretation: "Không thể cấp lại số credit đó cho vùng khác trước khi chứng minh không dùng trùng." },
    ], diagnosis: "Global quota có thể được chia thành allowance đã đặt trước, mỗi credit chỉ được cấp một lần. Đổi tính linh hoạt và utilization lấy ít RTT; partition chỉ tiêu thụ phần đã cấp rồi phải dừng.",
    strategies: [
      { name: "Counter toàn cầu mỗi request", mechanism: "Mỗi request xin một credit nguyên tử, từ chối khi coordinator không đáp ứng.", tradeoff: "Dễ giữ hard limit, thêm độ trễ và phụ thuộc coordinator." },
      { name: "Block đặt trước 1.000", mechanism: "Coordinator trừ credit nguyên tử theo block; local tiêu dần bằng atomic counter, không dùng lại block ID.", tradeoff: "Giảm call 1.000 lần, credit có thể kẹt ở region nhàn rỗi và partition giảm availability." },
      { name: "Mỗi region quota 100.000", mechanism: "Ba region giữ ba counter không phối hợp.", tradeoff: "Rẻ và khả dụng cục bộ nhưng có thể cho qua gấp ba quota." },
    ], recommended: 1,
    code: shell(['etcdctl endpoint health', 'etcdctl get /quota/window-42/remaining', 'etcdctl get /quota/window-42/blocks/ --prefix', 'kubectl apply -f quota-block-reservation.yaml', 'kubectl rollout status -n edge deployment/quota-router', 'etcdctl get /quota/window-42/blocks/ --prefix', 'kubectl logs -n edge deploy/quota-router --since=10m', 'etcdctl get /quota/window-42/remaining', 'etcdctl get /quota/window-42/blocks/ --prefix']),
    runbook: [{ title: "Đếm credit đã cấp", note: "Dùng consistent read và reservation ledger; trạng thái remaining phải trừ toàn bộ block đã cấp, chưa phải chỉ credit đã tiêu.", code: 'runbook.sh:1-3' }, { title: "Canary reservation nguyên tử", note: "Ứng dụng dùng transaction CAS/retry có giới hạn để trừ remaining và ghi unique block ID cùng lúc; đây là hợp đồng của service, một sysctl không tạo ra nó.", code: 'runbook.sh:4-6' }, { title: "Partition và đối soát", note: "Để region tiêu credit đã cấp rồi hết phải dừng; không cấp lại block chỉ từ heartbeat timeout, kiểm tổng reservation<=quota.", code: 'runbook.sh:7-9' }],
    fault: "Coordinator partition, ba region mỗi nơi còn 1.000 credit đã cấp", rollback: "Nếu tổng reservation vượt quota, dừng cấp mới và đối soát block ID; không reset counter cục bộ trong cửa sổ đang chạy hoặc reclaim credit mù quáng.",
    verification: ["Tổng reservation không vượt 100.000.", "Block ID không được phát hành/tiêu hai lần.", "Partition chỉ dùng credit đã cấp rồi fail-closed khi hết."], followUp: "Tính utilization khi một region có tải cao cần credit nhưng region khác đang kẹt block nhàn rỗi; đề xuất return protocol không double-spend.",
    assess: ({ strategy, load, fault }) => {
      const wanted = 6000 * load * 10, cap = strategy === 2 ? 300000 : 100000;
      const available = fault ? (strategy === 0 ? 0 : strategy === 1 ? 3000 : cap) : cap, admitted = Math.min(wanted, available);
      const overshoot = Math.max(0, admitted - 100000), calls = fault ? 0 : strategy === 0 ? admitted / 10 : strategy === 1 ? Math.ceil(admitted / 1000) / 10 : 0;
      return { metrics: [m("Request được cấp", admitted, 'req'), m("Vượt global quota", overshoot, 'req', 0), m("Call coordinator", calls, '/s'), m("Request phải chờ/từ chối", Math.max(0, wanted - admitted), 'req')], invariantHolds: overshoot === 0,
        outcome: " Nhận " + finite(admitted) + " request, vượt quota " + finite(overshoot) + "; coordinator cần khoảng " + finite(calls) + " call/s khi không partition." };
    },
    review: { prompt: "Region A mất heartbeat nhưng có thể vẫn đang phục vụ. Dòng nào gây double-spend credit?", lines: ['if regionA.heartbeatExpired():', '    remaining += regionA.unusedCredits', '    allocateBlock(regionB, 1000)', 'recordAuditEvent("reassigned")', 'persistReservationLedger()', 'return regionB.block'], bugs: [{ line: 2, why: "Heartbeat mất không chứng minh credit chưa tiêu hay region A đã dừng; cộng lại để cấp lại có thể double-spend." }], explain: "Cần proof return/fencing theo hợp đồng rõ ràng; TTL lease không tự xoá tác dụng credit đã dùng." },
    estimate: { prompt: "6.000 request/s, cấp theo block 1.000 credit, không có partition hay rounding đáng kể. Cần bao nhiêu call xin block/s?", answer: 6, unit: 'call/s', solution: "6.000/1.000=6 call/s; chưa tính retry hoặc traffic điều khiển." },
    signals: [{ text: "Coordinator phải trừ allowance trước khi cấp block.", correct: true, why: "Không chờ đến khi báo cáo credit đã tiêu mới đặt trước quota." }, { text: "Mất heartbeat đủ để cấp lại credit cũ ngay.", correct: false, why: "Region cũ có thể vẫn tiêu credit trong partition." }, { text: "Block lớn giảm call nhưng tăng credit kẹt.", correct: true, why: "Allowance có thể nằm ở region không cần dùng." }, { text: "Ba local quota 100.000 luôn giữ global 100.000.", correct: false, why: "Tổng có thể là 300.000." }],
    references: [{ title: 'etcd consistency and transaction guarantees', url: 'https://etcd.io/docs/v3.6/learning/api_guarantees/' }],
  },
  {
    id: 'arch-evacuation-dependencies', order: 1099, group: 'architecture', level: 'Senior',
    title: "Chuyển API sang region mới nhưng object và key vẫn ở region cũ", short: 'Evacuation dependencies',
    summary: "Diễn tập evacuation theo đồ thị phụ thuộc, kiểm cả dữ liệu, KMS, credential và capacity đã warm.",
    context: "Đội SRE chuyển DNS sang region B trong một phút. API B healthy tốt nhưng download hỏng vì objects và KMS key vẫn cần region A đang mất kết nối.",
    invariant: "Sau 10 phút evacuation, request quan trọng không cần region đã rút; object cần thiết giải mã được và capacity còn lại đủ tải.",
    assumptions: ["Tải cơ sở 800 RPS, region B có API capacity 1.200 RPS.", "Tập objects phục vụ hot là 120 GiB; copy theo yêu cầu có 100 MiB/s, replica warm đã có 100% kèm KMS/identity đúng.", "Tiêm lỗi: region A không còn đọc dữ liệu được. Copy chỉ bắt đầu sau khi A đã mất thì không có nguồn; model dùng recovery time 3.600 s để biểu diễn vượt hẳn RTO, không dự báo thời gian thật."],
    systems: ['Global router', "Region B API", 'Object replica', 'KMS and identity'],
    evidence: [
      { source: 'DR synthetic download', observation: "API/health 200 nhưng download 403/timeout.", interpretation: "Health nông không thử object read và decrypt." },
      { source: 'Dependency trace', observation: "Span GetObject và Decrypt vẫn gọi region A.", interpretation: "DNS API đã đổi nhưng request path chưa thoát failure domain." },
      { source: 'Replica inventory', observation: "Bucket B đủ file nhưng role B không có quyền decrypt.", interpretation: "Bản sao byte không đủ; khoá và identity là dependency thật sự." },
    ], diagnosis: "Evacuation phải vượt qua đồ thị phụ thuộc của request quan trọng. Warm replica, quyền giải mã, credential và capacity trước lỗi; rồi thử request thật với region cũ bị chặn.",
    strategies: [
      { name: "Chỉ đổi API routing", mechanism: "Chuyển traffic vào B nhưng object/KMS vẫn ở A.", tradeoff: "Route nhanh nhưng không phục hồi nghiệp vụ download." },
      { name: "Copy hotset sau kích hoạt", mechanism: "Khi bắt đầu DR mới copy 120 GiB theo băng thông 100 MiB/s.", tradeoff: "Đỡ tốn storage nhàn rỗi nhưng vượt 10 phút và không thực hiện được nếu nguồn đã mất." },
      { name: "Warm bytes, key và identity", mechanism: "Replicate hotset trước, sử dụng key/role được phép tại B, kiểm checksum/decrypt và diễn tập chặn A.", tradeoff: "Tốn chi phí replication và quản lý quyền; phải kiểm RPO đối với object vừa ghi." },
    ], recommended: 2,
    code: shell(['aws s3api head-object --bucket dr-hotset --key canary/object.bin --region eu-west-1', 'aws sts get-caller-identity --region eu-west-1', 'aws kms describe-key --key-id alias/dr-objects --region eu-west-1', 'aws s3 cp s3://dr-hotset/canary/object.bin /tmp/dr-canary.bin --region eu-west-1', 'sha256sum /tmp/dr-canary.bin', 'curl -fsS https://dr.example.test/canary/download', 'kubectl --context=dr logs -n api deploy/downloads --since=10m', 'kubectl --context=dr get configmap dependency-regions -n api -o yaml', 'curl -fsS https://dr.example.test/canary/download']),
    runbook: [{ title: "Map dependency đủ dùng", note: "Inventory object, key, role và region thực của từng hop; không xem health API là bằng chứng DR hoàn tất.", code: 'runbook.sh:1-3' }, { title: "Đọc và decrypt canary", note: "Dùng đúng role B đọc canary, kiểm checksum và download end-to-end; key policy phải cho quyền vừa đủ.", code: 'runbook.sh:4-6' }, { title: "Chặn region cũ trong drill", note: "Cô lập kết nối về A trong môi trường thử, đọc trace/log để tìm bất kỳ hop còn sót.", code: 'runbook.sh:7-9' }],
    fault: "Region nguồn A không còn đọc objects/KMS được", rollback: "Nếu bộ request quan trọng còn phụ thuộc A, dừng tăng traffic và dùng degraded mode đã định nghĩa; không khẳng định đạt RTO chỉ vì DNS đã đổi.",
    verification: ["Canary download/decrypt thành công với A đã bị chặn.", "Không còn span bắt buộc hướng về A.", "Kiểm object mới gần RPO và capacity B ở đúng tải failover."], followUp: "Thêm queue, email provider và secret issuer vào dependency graph, rồi tìm vòng phụ thuộc trong runbook DR.",
    assess: ({ strategy, load, fault }) => {
      const rate = 800 * load, gib = 120 * load, recovery = strategy === 2 ? 60 : strategy === 0 || fault ? 3600 : gib * 1024 / 100;
      const reachable = strategy === 2 || (!fault && strategy === 1), capacity = reachable ? 1200 : 0;
      return { metrics: [m("Thời gian phục hồi", recovery, 's', 600), m("Capacity độc lập A", capacity, 'RPS', rate, true), m("Hotset cần có", gib, 'GiB'), m("Hop còn lệ thuộc A", strategy === 2 ? 0 : strategy === 0 ? 2 : fault ? 1 : 0, 'hop', 0)], invariantHolds: recovery <= 600 && capacity >= rate,
        outcome: " Phục hồi mô hình " + finite(recovery) + " giây, capacity không cần A " + capacity + " RPS; RTO 10 phút chỉ đạt khi dữ liệu và quyền đã sẵn sàng." };
    },
    review: { prompt: "Region A đã rút. Dòng config nào vẫn là dependency bắt buộc về A?", lines: ['api_region: eu-west-1', 'object_bucket_region: eu-west-1', 'object_bucket: dr-hotset', 'kms_endpoint_region: eu-central-1', 'dr_source_region: eu-central-1', 'health_path: /live', 'required_test: download_and_decrypt'], bugs: [{ line: 4, why: "Decrypt vẫn gọi region A(eu-central-1), làm hỏng download khi region nguồn không truy cập được." }], explain: "Không đánh dấu dr_source_region vì chỉ là metadata; endpoint thực của KMS mới là hop đang chặn nghiệp vụ." },
    estimate: { prompt: "Copy 120 GiB qua 100 MiB/s, bỏ qua overhead. Cần bao nhiêu giây?", answer: 1228.8, unit: 'giây', solution: "120×1.024/100=1.228,8 giây, khoảng 20,48 phút, vượt RTO 10 phút." },
    signals: [{ text: "Bytes đủ nhưng KMS/role sai vẫn có thể không phục vụ được.", correct: true, why: "Giải mã và identity là phụ thuộc bắt buộc." }, { text: "Đổi DNS trong 1 phút chứng minh RTO nghiệp vụ 1 phút.", correct: false, why: "Cần request end-to-end hoàn thành." }, { text: "Drill nên chặn region cũ để tìm dependency ẩn.", correct: true, why: "Nếu còn đường về A, có thể không phát hiện sự phụ thuộc." }, { text: "Copy bắt đầu sau khi nguồn đã mất luôn hoàn thành được.", correct: false, why: "Không có nguồn khả dụng để đọc." }],
    references: [{ title: 'AWS Reliability Pillar: disaster recovery', url: 'https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/plan-for-disaster-recovery-dr.html' }, { title: "AWS S3 replication", url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/replication.html' }],
  },
];
