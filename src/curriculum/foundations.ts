import type { LabLesson, TraceFrame, TraceNode, TraceEdge } from './types';
import { integer, numbers } from './types';

function record(frames: TraceFrame[], frame: TraceFrame) {
  frames.push(structuredClone(frame));
}

function list(raw: string, maximum: number): number[] {
  return raw.trim() ? numbers(raw, maximum) : [];
}

function choice<T extends string>(raw: string, allowed: readonly T[], label: string): T {
  if (!allowed.includes(raw as T)) throw new Error(`${label} không hợp lệ.`);
  return raw as T;
}

const executionTrace: LabLesson = {
  id: 'execution-trace', track: 'foundations', group: 'execution-model',
  title: 'Theo dấu một chương trình', subtitle: 'Dòng lệnh nào chạy, trạng thái nào đổi?',
  summary: 'Đi cùng con trỏ lệnh qua vòng lặp và nhánh điều kiện. Quan sát biến trước và sau mỗi phép gán để tự suy ra kết quả.',
  tags: ['Program counter', 'Trạng thái', 'Rẽ nhánh'], difficulty: 'Cơ bản', minutes: 12, kind: 'table',
  code: `function traceSum(n: number, threshold: number, bonus: number) {
  let total = 0;
  let i = 0;
  while (i < n) {
    total += i;
    i += 1;
  }
  if (total >= threshold) {
    total *= 2;
  } else {
    total += bonus;
  }
  return { total, iterations: i };
}`,
  inputs: [
    { key: 'n', label: 'Số lượt lặp', default: '4', type: 'number', min: 0, max: 8 },
    { key: 'threshold', label: 'Ngưỡng nhân đôi', default: '5', type: 'number', min: -20, max: 50 },
    { key: 'bonus', label: 'Số cộng nếu dưới ngưỡng', default: '3', type: 'number', min: -20, max: 20 },
  ],
  presets: [
    { label: 'Đi qua nhánh nhân đôi', values: { n: '4', threshold: '5', bonus: '3' } },
    { label: 'Đi qua nhánh cộng', values: { n: '3', threshold: '10', bonus: '7' } },
    { label: 'Không lặp lần nào', values: { n: '0', threshold: '1', bonus: '3' } },
    { label: 'Đúng bằng ngưỡng', values: { n: '3', threshold: '3', bonus: '9' } },
  ],
  build(input) {
    const n = integer(input.n, 0, 8, 'Số lượt lặp');
    const threshold = integer(input.threshold, -20, 50, 'Ngưỡng');
    const bonus = integer(input.bonus, -20, 20, 'Số cộng');
    const frames: TraceFrame[] = [];
    let total: number | undefined;
    let i: number | undefined;
    let additions = 0;
    const emit = (title: string, explanation: string, line: number, changed?: string, result?: string) => record(frames, {
      title, explanation, line,
      rows: [
        { label: 'n', values: [n] }, { label: 'threshold', values: [threshold] }, { label: 'bonus', values: [bonus] },
        { label: 'total', values: [total ?? 'chưa khởi tạo'], active: changed === 'total' ? [0] : [] },
        { label: 'i', values: [i ?? 'chưa khởi tạo'], active: changed === 'i' ? [0] : [] },
      ],
      stats: { 'Dòng vừa chạy': line, 'Phép cộng vào total': additions, 'Lượt đã hoàn tất': i ?? 0 }, result,
    });
    emit('Nhận đầu vào', `Lời gọi nhận n=${n}, threshold=${threshold}, bonus=${bonus}. Hàm có bộ biến riêng; total và i chưa được khởi tạo.`, 1);
    total = 0;
    emit('Khởi tạo biến tích lũy', 'Dòng 2 tạo total với giá trị 0. Đây là trạng thái sau khi dòng được tô sáng chạy xong.', 2, 'total');
    i = 0;
    emit('Bắt đầu từ i = 0', 'i là biến điều khiển vòng lặp. Chưa cộng phần tử nào nên tổng hiện tại bằng 0.', 3, 'i');
    while (true) {
      const enters = i < n;
      emit(enters ? `Kiểm tra ${i} < ${n}: đúng` : `Kiểm tra ${i} < ${n}: sai`, enters
        ? 'Điều kiện đúng nên con trỏ lệnh đi vào thân while. Việc kiểm tra chưa thay đổi total hay i.'
        : 'Điều kiện sai nên bỏ qua thân while và chuyển đến if. Vòng lặp kết thúc bởi điều kiện, không phải bởi số dòng đã đi qua.', 4);
      if (!enters) break;
      const before = total;
      total += i;
      additions++;
      emit(`Cộng i = ${i} vào total`, `${before} + ${i} = ${total}. Phép gán ghi đè giá trị total cũ; i chưa đổi ở bước này.`, 5, 'total');
      i++;
      emit(`Tăng i thành ${i}`, 'Dòng tăng biến chạy sau phép cộng. Con trỏ lệnh sẽ quay lại điều kiện while với giá trị i mới.', 6, 'i');
    }
    const doubled = total >= threshold;
    emit(`Kiểm tra ${total} ≥ ${threshold}`, doubled ? 'Điều kiện đúng. Chỉ nhánh nhân đôi sẽ chạy; nhánh else bị bỏ qua.' : 'Điều kiện sai. Chỉ nhánh else sẽ chạy; total chưa thay đổi vì vừa mới kiểm tra.', 8);
    const before = total;
    if (doubled) {
      total *= 2;
      emit('Thực hiện nhánh nhân đôi', `${before} × 2 = ${total}. Một lần chạy không thực hiện cả hai nhánh của if/else.`, 9, 'total');
    } else {
      total += bonus;
      additions++;
      emit('Thực hiện nhánh cộng', `${before} + ${bonus} = ${total}. bonus có thể âm; phép gán vẫn tuân theo cùng quy tắc.`, 11, 'total');
    }
    emit('Trả kết quả và kết thúc hàm', `Hàm trả total=${total}, iterations=${i}. Đổi ngưỡng để giữ nguyên vòng lặp nhưng làm thay đổi nhánh cuối.`, 13, undefined, `total = ${total}; iterations = ${i}`);
    return frames;
  },
  explain: [
    { title: 'Thực thi là chuỗi trạng thái', body: 'Một dòng code mô tả thao tác; một lần thực thi tạo ra giá trị cụ thể. Bảng ở mỗi bước là ảnh chụp sau dòng được tô sáng. Đọc total và i ở từng ảnh dễ kiểm chứng hơn việc đoán kết quả từ toàn bộ chương trình.' },
    { title: 'Con trỏ lệnh không chỉ đi xuống', body: 'Sau thân while, điều khiển quay về điều kiện. if chọn đúng một nhánh. Trong mô phỏng này, “dòng vừa chạy” là vị trí ở cấp mã nguồn; CPU thực tế có thể chạy nhiều lệnh máy cho một dòng TypeScript.' },
    { title: 'Giá trị cũ và giá trị mới', body: 'total += i tương đương lấy total cũ cộng i rồi gán trở lại total. i += 1 chỉ có tác dụng ở bước tiếp theo. Khi n=0, thân while không chạy nhưng phần rẽ nhánh và return vẫn chạy.' },
    { title: 'Tự kiểm chứng', body: 'Chọn n=3: các số được cộng là 0, 1, 2 nên tổng trước if là 3. Thử ngưỡng 3 và 4 để thấy dấu ≥ quyết định nhánh. Cách lập bảng này cũng hữu ích khi theo dấu một bộ lọc hoặc bộ đếm trong request handler.' },
  ],
  challenge: {
    question: 'Với n=3, threshold=3, bonus=10, giá trị total được trả về là bao nhiêu?',
    options: ['3', '6', '13', '16'], answer: 1,
    explanation: 'Vòng lặp cộng 0+1+2=3. Vì 3≥3, nhánh nhân đôi trả 6; nhánh cộng bonus không chạy.',
  },
};

const variablesMutation: LabLesson = {
  id: 'variables-mutation', track: 'foundations', group: 'execution-model',
  title: 'Biến, tham chiếu & thay đổi dữ liệu', subtitle: 'Đổi một liên kết hay sửa đối tượng chung?',
  summary: 'Tách tên biến khỏi đối tượng mà nó tham chiếu. Thử alias, bản sao và phép gán mới để nhìn rõ ai thấy một thay đổi.',
  tags: ['Object identity', 'Aliasing', 'Mutation'], difficulty: 'Cơ bản', minutes: 14, kind: 'memory',
  code: `function mutation(initial: number, delta: number, replace: boolean) {
  let current = { value: initial };
  const alias = current;
  const copy = { ...current };
  alias.value += delta;
  if (replace) {
    current = { value: initial * 10 };
  }
  current.value += 1;
  return { current: current.value, alias: alias.value, copy: copy.value };
}`,
  inputs: [
    { key: 'initial', label: 'Giá trị ban đầu', default: '5', type: 'number', min: -9, max: 9 },
    { key: 'delta', label: 'Lượng sửa qua alias', default: '3', type: 'number', min: -9, max: 9 },
    { key: 'replace', label: 'Gán current sang đối tượng mới', default: 'yes', type: 'select', options: [{ value: 'yes', label: 'Có, tạo đối tượng mới' }, { value: 'no', label: 'Không, giữ đối tượng chung' }] },
  ],
  presets: [
    { label: 'Sửa chung rồi tách tham chiếu', values: { initial: '5', delta: '3', replace: 'yes' } },
    { label: 'Hai tên cùng một đối tượng', values: { initial: '5', delta: '3', replace: 'no' } },
    { label: 'Giá trị bằng nhau, đối tượng khác nhau', values: { initial: '0', delta: '0', replace: 'yes' } },
    { label: 'Thay đổi bằng số âm', values: { initial: '-2', delta: '-4', replace: 'no' } },
  ],
  build(input) {
    const initial = integer(input.initial, -9, 9, 'Giá trị ban đầu');
    const delta = integer(input.delta, -9, 9, 'Lượng thay đổi');
    const replace = choice(input.replace, ['yes', 'no'] as const, 'Chế độ gán') === 'yes';
    const frames: TraceFrame[] = [];
    const objects: Record<string, number> = {};
    const bindings: Record<string, string> = {};
    const emit = (title: string, explanation: string, line: number, activeObject?: string, changedBinding?: string, result?: string) => {
      const positions: Record<string, number> = { current: 65, alias: 165, copy: 265 };
      const objectPositions: Record<string, number> = { '#1': 65, '#2': 265, '#3': 165 };
      const nodes: TraceNode[] = Object.keys(bindings).map(name => ({ id: name, label: name, x: 105, y: positions[name], tone: name === changedBinding ? 'active' : 'muted' }));
      for (const [id, value] of Object.entries(objects)) nodes.push({ id, label: `${id} · value = ${value}`, x: 445, y: objectPositions[id], tone: id === activeObject ? 'active' : 'done' });
      const edges: TraceEdge[] = Object.entries(bindings).map(([name, id]) => ({ from: name, to: id, active: name === changedBinding || id === activeObject }));
      record(frames, {
        title, explanation, line, nodes, edges,
        rows: ['current', 'alias', 'copy'].map(name => ({ label: name, values: bindings[name] ? [bindings[name], `value = ${objects[bindings[name]]}`] : ['chưa khởi tạo'], active: name === changedBinding ? [0] : bindings[name] === activeObject ? [1] : [] })),
        stats: { 'Đối tượng đã tạo': Object.keys(objects).length, 'Tạo mới current': replace ? 'có' : 'không' }, result,
      });
    };
    emit('Tách tên biến khỏi đối tượng', `Đầu vào initial=${initial}, delta=${delta}, replace=${replace}. Các nhãn #1, #2, #3 là danh tính trong mô hình, không phải địa chỉ bộ nhớ thật.`, 1);
    objects['#1'] = initial; bindings.current = '#1';
    emit('Tạo đối tượng #1', 'Biểu thức object tạo một đối tượng mới. Biến current giữ tham chiếu tới #1, không chứa một bản sao độc lập của đối tượng.', 2, '#1', 'current');
    bindings.alias = bindings.current;
    emit('Thêm tên alias cho cùng #1', 'Phép gán sao chép giá trị tham chiếu. current và alias cùng nhìn vào #1; chưa có đối tượng mới.', 3, '#1', 'alias');
    objects['#2'] = objects['#1']; bindings.copy = '#2';
    emit('Spread tạo bản sao #2', 'copy trỏ vào đối tượng #2 mới. Thuộc tính value là số nên được sao chép theo giá trị; sửa #1 sẽ không sửa #2.', 4, '#2', 'copy');
    objects['#1'] += delta;
    emit('Sửa #1 qua alias', `#1 đổi từ ${initial} thành ${objects['#1']}. Cả current và alias thấy giá trị mới; copy vẫn thấy ${initial} trong #2. const không đóng băng nội dung đối tượng.`, 5, '#1', 'alias');
    emit(replace ? 'Chọn tạo đối tượng thay thế' : 'Giữ nguyên current', replace ? 'Điều kiện đúng. Dòng tiếp theo sẽ chuyển liên kết current, còn alias vẫn giữ liên kết cũ.' : 'Điều kiện sai. Dòng tạo đối tượng #3 bị bỏ qua; current và alias tiếp tục chia sẻ #1.', 6);
    if (replace) {
      objects['#3'] = initial * 10; bindings.current = '#3';
      emit('Chuyển current sang #3', `#3 có value=${objects['#3']}. Đây là gán lại biến current, không phải sửa #1. alias vẫn trỏ vào #1 với value=${objects['#1']}.`, 7, '#3', 'current');
    }
    objects[bindings.current]++;
    emit('Sửa đối tượng current đang giữ', replace ? `Chỉ #3 tăng thêm 1. alias không đổi vì vẫn giữ #1; copy vẫn giữ #2.` : `#1 tăng thêm 1. current và alias cùng thấy ${objects['#1']}, còn copy không đổi.`, 9, bindings.current, 'current');
    const result = `current = ${objects[bindings.current]}; alias = ${objects[bindings.alias]}; copy = ${objects[bindings.copy]}`;
    emit('Đọc ba liên kết để trả kết quả', `${result}. Danh tính đối tượng, không phải tên biến hay việc các số bằng nhau, quyết định thay đổi có được chia sẻ hay không.`, 10, undefined, undefined, result);
    return frames;
  },
  explain: [
    { title: 'Alias là tên khác của cùng dữ liệu', body: 'Sau const alias=current, hai biến giữ cùng tham chiếu. alias.value+=delta sửa đối tượng được chia sẻ. Việc đổi tên biến không tạo thêm vùng dữ liệu cho object.' },
    { title: 'Gán lại và mutation khác nhau', body: 'current={value:…} tạo object mới rồi đổi liên kết current. alias tiếp tục giữ object cũ. current.value+=1 đi theo liên kết current tại thời điểm đó rồi sửa thuộc tính của object đích.' },
    { title: 'const và bản sao nông', body: 'const ngăn gán lại chính biến alias; nó vẫn cho phép sửa alias.value. Spread {...current} tạo bản sao nông. Ví dụ này chỉ có một thuộc tính số nên hai object độc lập; nếu thuộc tính là object lồng nhau thì tham chiếu bên trong vẫn có thể được chia sẻ.' },
    { title: 'Ứng dụng khi đọc code thật', body: 'Khi cache, state giao diện hoặc tham số hàm bị thay đổi bất ngờ, hãy vẽ các biến và mũi nối tới object. Kiểm tra dòng đang sửa object chung hay chỉ đổi liên kết cục bộ. Không suy ra object giống nhau chỉ vì các thuộc tính hiện có giá trị bằng nhau.' },
  ],
  challenge: {
    question: 'initial=2, delta=3 và không tạo current mới. Sau current.value+=1, ba giá trị là gì?',
    options: ['current=6, alias=6, copy=2', 'current=6, alias=5, copy=2', 'current=6, alias=6, copy=6', 'current=3, alias=5, copy=2'], answer: 0,
    explanation: 'current và alias cùng giữ #1: 2+3+1=6. copy giữ #2 riêng, được chụp trước mutation nên vẫn bằng 2.',
  },
};

const arraysIndexing: LabLesson = {
  id: 'arrays-indexing', track: 'foundations', group: 'execution-model',
  title: 'Mảng, chỉ mục & giới hạn', subtitle: 'Một phần tử được chọn và một lần duyệt đầy đủ',
  summary: 'Đọc mảng bằng chỉ mục bắt đầu từ 0, kiểm tra biên trước khi truy cập và đếm số lần đọc khi tính tổng.',
  tags: ['Index', 'Bounds', 'Traversal'], difficulty: 'Cơ bản', minutes: 12, kind: 'array',
  code: `function inspectArray(values: number[], index: number) {
  const inBounds = index >= 0 && index < values.length;
  const selected = inBounds ? values[index] : undefined;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
  }
  return { inBounds, selected, sum };
}`,
  inputs: [
    { key: 'values', label: 'Mảng số', default: '8, 3, 6, 2, 9', hint: 'Tối đa 8 số nguyên; để trống để thử mảng rỗng.' },
    { key: 'index', label: 'Chỉ mục cần đọc', default: '2', type: 'number', min: -1, max: 8 },
  ],
  presets: [
    { label: 'Chọn một phần tử ở giữa', values: { values: '8, 3, 6, 2, 9', index: '2' } },
    { label: 'Phần tử cuối cùng', values: { values: '4, -2, 7', index: '2' } },
    { label: 'Sai biên: index bằng length', values: { values: '4, -2, 7', index: '3' } },
    { label: 'Mảng rỗng', values: { values: '', index: '0' } },
    { label: 'Chỉ mục âm', values: { values: '5, 5, 5', index: '-1' } },
  ],
  build(input) {
    const values = list(input.values, 8);
    const index = integer(input.index, -1, 8, 'Chỉ mục');
    const inBounds = index >= 0 && index < values.length;
    const frames: TraceFrame[] = [];
    let selected: number | undefined;
    let sum = 0;
    let reads = 0;
    let processed = 0;
    const emit = (title: string, explanation: string, line: number, active: number[] = [], i?: number, result?: string) => record(frames, {
      title, explanation, line, values, active, done: Array.from({ length: processed }, (_, j) => j),
      pointers: { ...(inBounds ? { index } : {}), ...(i !== undefined && i < values.length ? { i } : {}) },
      rows: [{ label: 'Chọn trực tiếp', values: [`index = ${index}`, selected ?? 'undefined'] }, { label: 'Duyệt tính tổng', values: [`đã cộng ${processed}/${values.length} phần tử`, sum] }],
      stats: { length: values.length, 'Chỉ mục yêu cầu': index, 'Lần đọc phần tử': reads, sum }, result,
    });
    emit('Nhận mảng và chỉ mục', values.length ? `Mảng có ${values.length} phần tử, chỉ mục hợp lệ từ 0 đến ${values.length - 1}. Các số bên dưới ô là vị trí, không phải giá trị.` : 'Mảng rỗng có length=0 và không có chỉ mục phần tử hợp lệ.', 1);
    emit(inBounds ? 'Chỉ mục nằm trong mảng' : 'Chặn truy cập ngoài phạm vi', `${index} >= 0 và ${index} < ${values.length}: ${inBounds ? 'đúng' : 'sai'}. Giới hạn trên dùng dấu < vì chỉ mục cuối là length−1.`, 2, inBounds ? [index] : []);
    if (inBounds) { selected = values[index]; reads++; }
    emit(inBounds ? `Đọc values[${index}] = ${selected}` : 'selected nhận undefined', inBounds ? 'Đọc trực tiếp một phần tử, không phải đi qua các vị trí đứng trước nó. Lần đọc này được tính vào bộ đếm.' : 'Toán tử điều kiện chỉ thực hiện nhánh undefined. Không truy cập phần tử và không tăng bộ đếm đọc.', 3, inBounds ? [index] : []);
    emit('Khởi tạo sum = 0', 'Tổng dùng phần tử trung hòa 0. Việc đọc một phần tử trước đó không tự động cộng nó vào sum.', 4);
    let i = 0;
    while (true) {
      emit(i < values.length ? `i=${i}: còn phần tử` : `i=${i}: hết mảng`, i < values.length ? `Kiểm tra ${i} < ${values.length}. Chỉ dòng trong thân for mới đọc values[i].` : 'Điều kiện sai nên thân for không chạy. Không đọc values[length], kể cả ở mảng rỗng.', 5, i < values.length ? [i] : [], i);
      if (i >= values.length) break;
      const before = sum;
      sum += values[i]; reads++; processed++;
      emit(`Cộng phần tử ở vị trí ${i}`, `${before} + ${values[i]} = ${sum}. Cùng một giá trị có thể xuất hiện ở nhiều vị trí; lần duyệt vẫn xử lý từng ô một lần.`, 6, [i], i);
      i++;
      emit(`Tăng chỉ mục duyệt thành ${i}`, 'Phần tăng i++ thuộc dòng for. Nếu chưa tới length, lần tiếp theo sẽ xử lý ô kế tiếp.', 5, [], i);
    }
    const result = `selected = ${selected ?? 'undefined'}; sum = ${sum}`;
    emit('Trả kết quả', `Đã đọc ${values.length} phần tử khi tính tổng${inBounds ? ' và 1 phần tử khi chọn trực tiếp' : '; lần chọn trực tiếp bị chặn'}. ${result}.`, 8, [], undefined, result);
    return frames;
  },
  explain: [
    { title: 'Giá trị khác với vị trí', body: 'Ở [8,3,6], chỉ mục 0 chứa 8 và chỉ mục 2 chứa 6. Mảng dài n có vị trí từ 0 đến n−1. Trường hợp index=n là lỗi lệch một đơn vị rất thường gặp.' },
    { title: 'Kiểm tra biên trước khi đọc', body: 'Code chỉ đọc values[index] khi index>=0 và index<length. Nó trả undefined nếu ngoài biên rồi vẫn tính tổng. Với JavaScript, truy cập ngoài biên thường trả undefined; ngôn ngữ khác có thể báo lỗi hoặc có hành vi khác, nên đừng suy rộng từ mô phỏng TypeScript.' },
    { title: 'Một lần đọc và một lần duyệt', body: 'Chọn trực tiếp một phần tử là thao tác O(1) trong mô hình mảng đánh chỉ mục. Tính tổng phải đọc n phần tử, tức O(n). Bộ đếm ở đây chỉ tính đọc phần tử, không tính đọc length hay kiểm tra điều kiện. Các ô liền nhau là mô hình trực quan; JavaScript không cam kết mọi Array đều có bố trí liên tục giống mảng số native.' },
    { title: 'Mảng rỗng cũng là dữ liệu hợp lệ', body: 'Khi length=0, vòng lặp bỏ qua thân và sum vẫn bằng 0. Không cần tạo phần tử giả để thuật toán chạy. Thử chỉ mục cuối, chỉ mục bằng length, chỉ mục âm và mảng rỗng để kiểm chứng điều kiện biên.' },
  ],
  challenge: {
    question: 'Mảng có 5 phần tử. Điều kiện nào chấp nhận đúng mọi chỉ mục phần tử hợp lệ?',
    options: ['0 ≤ index ≤ 5', '0 ≤ index < 5', '1 ≤ index ≤ 5', 'index < 5, không cần kiểm tra cận dưới'], answer: 1,
    explanation: 'Chỉ mục hợp lệ là 0,1,2,3,4. Phải kiểm tra cả cận dưới 0 và cận trên loại trừ length.',
  },
};

const loopsInvariants: LabLesson = {
  id: 'loops-invariants', track: 'foundations', group: 'execution-model',
  title: 'Vòng lặp & điều luôn đúng', subtitle: 'Xây tổng tiền tố và kiểm chứng từng lượt',
  summary: 'Biến một vòng for thành lập luận có điểm bắt đầu, bất biến và điều kiện dừng. Dữ liệu âm hay mảng rỗng vẫn được xử lý đúng.',
  tags: ['Loop invariant', 'Prefix sum', 'Termination'], difficulty: 'Cơ bản', minutes: 15, kind: 'grid',
  code: `function prefixSums(values: number[]) {
  const prefix: number[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    prefix.push(sum);
  }
  return prefix;
}`,
  inputs: [{ key: 'values', label: 'Mảng cần tính tổng tiền tố', default: '3, 1, 4, 2, 5', hint: 'Tối đa 7 số; số âm hợp lệ. Để trống để thử mảng rỗng.' }],
  presets: [
    { label: 'Dãy số dương', values: { values: '3, 1, 4, 2, 5' } },
    { label: 'Có số âm và số 0', values: { values: '4, -6, 0, 5, -1' } },
    { label: 'Chỉ một phần tử', values: { values: '7' } },
    { label: 'Mảng rỗng', values: { values: '' } },
  ],
  build(input) {
    const values = list(input.values, 7);
    const prefix: number[] = [];
    const frames: TraceFrame[] = [];
    let sum = 0;
    let i = 0;
    let writes = 0;
    const emit = (title: string, explanation: string, line: number, cells: [number, number][] = [], invariant = true, result?: number[]) => record(frames, {
      title, explanation, line,
      matrix: [values, values.map((_, j) => prefix[j] ?? '·')], cells,
      rows: [{ label: 'values (đầu vào)', values }, { label: 'prefix (kết quả)', values: values.map((_, j) => prefix[j] ?? 'chưa ghi') }],
      stats: { i, sum, 'Ô kết quả đã ghi': writes, 'Bất biến ở đầu lượt': invariant ? 'đúng' : 'đang cập nhật lượt hiện tại' }, result,
    });
    emit('Nhận dãy đầu vào', 'Hàng trên là values; hàng dưới sẽ được xây từ trái sang phải. prefix[k] phải bằng tổng values[0] đến values[k].', 1);
    emit('Khởi tạo prefix rỗng', 'Chưa xử lý phần tử nào nên chưa có kết quả trung gian để lưu. Hàng thứ hai chỉ là các ô chờ, không phải số 0 đã ghi.', 2);
    emit('Khởi tạo sum = 0', 'Trước lượt i=0, tổng của đoạn chưa có phần tử là 0 và prefix có đúng 0 phần tử. Đây là cơ sở của bất biến.', 3);
    while (true) {
      const expected = values.slice(0, i).reduce((a, b) => a + b, 0);
      if (sum !== expected || prefix.length !== i) throw new Error('Bất biến tổng tiền tố bị vi phạm.');
      emit(i < values.length ? `Đầu lượt i=${i}: bất biến đúng` : 'Đạt điều kiện dừng', i < values.length
        ? `sum=${sum} là tổng các phần tử có chỉ mục <${i}; prefix có ${i} phần tử đúng. Kiểm tra ${i}<${values.length} cho phép xử lý ô tiếp theo.`
        : `i=length=${values.length}. Không còn phần tử chưa xử lý; bất biến cho biết toàn bộ prefix đã đúng.`, 4, i < values.length ? [[0, i]] : []);
      if (i >= values.length) break;
      const before = sum;
      sum += values[i];
      emit(`Đưa values[${i}] vào tổng`, `${before}+(${values[i]})=${sum}. sum đã bao gồm ô hiện tại nhưng chưa ghi prefix; bất biến tại đầu vòng không cần giữ ở giữa hai dòng này.`, 5, [[0, i]], false);
      prefix.push(sum); writes++;
      emit(`Ghi prefix[${i}] = ${sum}`, `Kết quả đoạn từ 0 đến ${i} đã được lưu. Các ô trước không bị sửa; phần chưa xử lý vẫn được để trống.`, 6, [[0, i], [1, i]], false);
      i++;
      emit(`Chuẩn bị lượt i=${i}`, `Sau i++, sum là tổng các chỉ mục <${i} và prefix có ${i} phần tử. Bất biến đã được khôi phục trước lần kiểm tra tiếp theo.`, 4);
    }
    emit('Trả toàn bộ tổng tiền tố', prefix.length ? `Kết quả là [${prefix.join(', ')}]. Có ${values.length} phép cộng và ${writes} lần ghi; không cần cộng lại từ đầu cho từng ô.` : 'Mảng rỗng trả mảng rỗng. Bất biến đúng ngay lúc khởi tạo và điều kiện for sai ngay lần đầu.', 8, [], true, prefix);
    return frames;
  },
  explain: [
    { title: 'Bất biến nằm ở một điểm xác định', body: 'Ở đầu mỗi lượt i: sum bằng tổng values[0..i−1], prefix có i phần tử và mỗi phần tử đã ghi đều đúng. Không yêu cầu phát biểu này đúng sau mọi dòng ở trong thân vòng lặp; ta chứng minh nó được khôi phục trước lượt kế tiếp.' },
    { title: 'Ba bước của lập luận', body: 'Khởi tạo: i=0, tổng đoạn rỗng là 0. Duy trì: cộng values[i], lưu sum rồi tăng i. Kết thúc: i=length nên prefix chứa kết quả cho mọi vị trí. Ba bước nối trạng thái đầu với yêu cầu đầu ra mà không cần thử mọi mảng có thể có.' },
    { title: 'Vì sao vòng lặp dừng?', body: 'length−i là số nguyên không âm tại đầu mỗi lượt hợp lệ. Mỗi lượt làm nó giảm 1 và length không bị thay đổi. Vì vậy vòng lặp không thể chạy mãi. Đây là lập luận về kết thúc; nó bổ sung cho bất biến về tính đúng.' },
    { title: 'Số âm không phá quy tắc', body: 'Tổng tiền tố có thể giảm khi gặp số âm. Bất biến nói về tổng, không hề nói kết quả phải tăng. Thuật toán làm n phép cộng và lưu n kết quả: thời gian O(n), bộ nhớ đầu ra O(n), bộ nhớ phụ ngoài đầu ra O(1).' },
  ],
  challenge: {
    question: 'Ở đầu lượt i, trước khi cộng values[i], phát biểu nào là bất biến của đoạn code?',
    options: ['sum là tổng toàn bộ mảng', 'sum là tổng các phần tử có chỉ mục nhỏ hơn i, prefix có i phần tử', 'prefix[i] luôn đã được ghi', 'sum luôn tăng so với lượt trước'], answer: 1,
    explanation: 'Các vị trí <i đã xử lý; vị trí i chưa xử lý. Số âm có thể làm sum giảm, nên tính tăng không phải bất biến.',
  },
};

const recursionCallStack: LabLesson = {
  id: 'recursion-call-stack', track: 'foundations', group: 'abstraction',
  title: 'Đệ quy & ngăn xếp lời gọi', subtitle: 'Mỗi lời gọi có biến riêng, mỗi return có nơi nhận',
  summary: 'Theo factorial từ lúc đẩy frame đến lúc trả kết quả. Nhìn rõ n của từng lời gọi và giá trị child khi ngăn xếp tháo dần.',
  tags: ['Call stack', 'Base case', 'Unwinding'], difficulty: 'Cơ bản', minutes: 14, kind: 'stack',
  code: `function factorial(n: number): number {
  if (n <= 1) return 1;
  const child = factorial(n - 1);
  return n * child;
}`,
  inputs: [{ key: 'n', label: 'Tính n! với n', default: '4', type: 'number', min: 0, max: 6, hint: 'Giới hạn 0–6 để nhìn rõ từng frame; không phải giới hạn của thuật toán.' }],
  presets: [
    { label: '4! và quá trình quay lui', values: { n: '4' } },
    { label: 'Trường hợp cơ sở 0!', values: { n: '0' } },
    { label: 'Trường hợp cơ sở 1!', values: { n: '1' } },
    { label: 'Sâu hơn: 6!', values: { n: '6' } },
  ],
  build(input) {
    const n = integer(input.n, 0, 6, 'n');
    type Call = { n: number; child?: number; status: string };
    const stack: Call[] = [];
    const frames: TraceFrame[] = [];
    let calls = 0;
    let multiplications = 0;
    let maximumDepth = 0;
    const emit = (title: string, explanation: string, line: number, result?: number) => record(frames, {
      title, explanation, line,
      values: stack.map(call => `factorial(${call.n})`), active: stack.length ? [stack.length - 1] : [],
      rows: stack.map((call, index) => ({ label: `factorial(${call.n})`, values: [`n = ${call.n}`, call.child === undefined ? 'child: chưa có' : `child = ${call.child}`, call.status], active: index === stack.length - 1 ? [0, 1, 2] : [] })),
      stats: { 'Lời gọi đã tạo': calls, 'Độ sâu hiện tại': stack.length, 'Sâu nhất': maximumDepth, 'Phép nhân': multiplications }, result,
    });
    const visit = (value: number): number => {
      const call: Call = { n: value, status: 'đang chạy' };
      stack.push(call); calls++; maximumDepth = Math.max(maximumDepth, stack.length);
      emit(`Đẩy frame factorial(${value})`, `Lời gọi mới có n=${value} riêng. ${stack.length > 1 ? 'Frame bên dưới tạm dừng, giữ n của chính nó để dùng sau khi hàm con trả về.' : 'Đây là frame của lời gọi ngoài cùng.'}`, 1);
      const base = value <= 1;
      emit(base ? `n=${value}: gặp trường hợp cơ sở` : `n=${value}: cần lời gọi nhỏ hơn`, base ? 'Điều kiện n≤1 đúng. Hàm có thể trả ngay mà không tạo thêm lời gọi.' : `Điều kiện n≤1 sai. Cần biết factorial(${value - 1}) trước khi thực hiện phép nhân.`, 2);
      if (base) {
        call.status = 'trả 1';
        emit(`factorial(${value}) trả 1`, 'Frame trên cùng hoàn tất. Ở bước kế tiếp nó được lấy khỏi stack để lời gọi đang chờ bên dưới tiếp tục.', 2, 1);
        stack.pop();
        return 1;
      }
      call.status = `đợi factorial(${value - 1})`;
      emit(`Tạm dừng để gọi factorial(${value - 1})`, `Dòng 3 chưa gán được child. Frame n=${value} được giữ nguyên trong ngăn xếp trong khi lời gọi con chạy.`, 3);
      const child = visit(value - 1);
      call.child = child; call.status = 'đã nhận kết quả con';
      emit(`factorial(${value}) nhận child=${child}`, `Hàm con đã return và frame con đã được lấy ra. Bây giờ dòng 3 mới hoàn tất phép gán child=${child} trong frame n=${value}.`, 3);
      const result = value * child; multiplications++; call.status = `trả ${result}`;
      emit(`Trả ${value} × ${child} = ${result}`, `Dùng n=${value} của frame hiện tại, không dùng n của lời gọi con. Giá trị ${result} sẽ trở thành child của frame bên dưới nếu còn lời gọi chờ.`, 4, result);
      stack.pop();
      return result;
    };
    const result = visit(n);
    emit('Lời gọi ngoài cùng đã kết thúc', `${n}!=${result}. Stack của ví dụ đã rỗng. Có ${calls} lời gọi, tối đa ${maximumDepth} frame cùng tồn tại và ${multiplications} phép nhân.`, n <= 1 ? 2 : 4, result);
    return frames;
  },
  explain: [
    { title: 'Một hàm, nhiều bộ biến', body: 'factorial(4) và factorial(3) dùng cùng phần code nhưng có n và child khác nhau. Mỗi lần gọi tạo một activation record, thường gọi là stack frame. Frame đang chạy nằm trên cùng; các frame dưới chờ kết quả.' },
    { title: 'Đi xuống để tìm cơ sở, đi lên để tính', body: 'Khi n>1, phép nhân phải chờ factorial(n−1). Khi n≤1, hàm trả 1. Các lời gọi sau đó nhận child rồi nhân với n của chính mình. Vì thế thứ tự trả về là ngược với thứ tự tạo lời gọi.' },
    { title: 'Điều kiện cơ sở và tiến triển', body: 'Miền đầu vào được giới hạn là số nguyên không âm. Mỗi lời gọi giảm n đúng 1 và dừng tại 0 hoặc 1. Nếu thiếu trường hợp cơ sở hoặc không giảm n, chuỗi lời gọi có thể không kết thúc và làm cạn stack.' },
    { title: 'Chi phí ngoài kết quả cuối', body: 'Với n≥1, ví dụ tạo n lời gọi và n−1 phép nhân: thời gian O(n), stack O(n). Bản lặp có thể dùng O(1) bộ nhớ phụ. Mô hình vẽ các frame logic; nó không mô phỏng kích thước byte hay bảo đảm tối ưu của runtime cụ thể.' },
  ],
  challenge: {
    question: 'Khi factorial(4) đang chờ factorial(3), giá trị n trong frame factorial(4) là bao nhiêu?',
    options: ['3, vì lời gọi con đã giảm n', '1, vì mọi frame chia sẻ cùng biến n', '4, vì mỗi lời gọi có tham số riêng', 'Chưa xác định cho đến khi hàm con trả về'], answer: 2,
    explanation: 'Frame ngoài giữ n=4. Hàm con nhận giá trị 3 trong frame mới; nó không sửa tham số n của lời gọi ngoài.',
  },
};

const bigO: LabLesson = {
  id: 'big-o', track: 'foundations', group: 'abstraction',
  title: 'Big-O bằng cách đếm thao tác', subtitle: 'Đếm một thao tác đã định nghĩa, rồi xét tăng trưởng',
  summary: 'Chạy bốn hình dạng xử lý trên cùng n: một lần, duyệt, hai vòng lồng và chia đôi. Phân biệt số đếm chính xác với độ phức tạp tiệm cận.',
  tags: ['O(1)', 'O(n)', 'O(n²)', 'O(log n)'], difficulty: 'Cơ bản', minutes: 15, kind: 'bars',
  code: `function count(n: number, shape: string) {
  let steps = 0;
  if (shape === "constant") steps += 1;
  if (shape === "linear") {
    for (let i = 0; i < n; i++) steps += 1;
  }
  if (shape === "quadratic") {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) steps += 1;
    }
  }
  if (shape === "logarithmic") {
    for (let size = n; size > 1; size = Math.floor(size / 2)) {
      steps += 1;
    }
  }
  return steps;
}`,
  inputs: [
    { key: 'n', label: 'Kích thước n', default: '4', type: 'number', min: 0, max: 6 },
    { key: 'shape', label: 'Hình dạng xử lý', default: 'quadratic', type: 'select', options: [{ value: 'constant', label: 'O(1) — một lần' }, { value: 'linear', label: 'O(n) — duyệt một lần' }, { value: 'quadratic', label: 'O(n²) — hai vòng lồng' }, { value: 'logarithmic', label: 'O(log n) — chia đôi' }] },
  ],
  presets: [
    { label: 'Hai vòng, n=4', values: { n: '4', shape: 'quadratic' } },
    { label: 'Một vòng, n=6', values: { n: '6', shape: 'linear' } },
    { label: 'Chia đôi số lẻ', values: { n: '5', shape: 'logarithmic' } },
    { label: 'n=0, vòng lặp không chạy', values: { n: '0', shape: 'linear' } },
    { label: 'Một thao tác kể cả n=0', values: { n: '0', shape: 'constant' } },
  ],
  build(input) {
    const n = integer(input.n, 0, 6, 'n');
    const shape = choice(input.shape, ['constant', 'linear', 'quadratic', 'logarithmic'] as const, 'Hình dạng xử lý');
    const frames: TraceFrame[] = [];
    let logarithmic = 0;
    for (let size = n; size > 1; size = Math.floor(size / 2)) logarithmic++;
    const totals = [1, n, n * n, logarithmic];
    const shapes = ['constant', 'linear', 'quadratic', 'logarithmic'];
    const labels = ['O(1)', 'O(n)', 'O(n²)', 'O(log n)'];
    const selected = shapes.indexOf(shape);
    let steps = 0;
    const emit = (title: string, explanation: string, line: number, extra: Record<string, number | string> = {}, result?: number) => record(frames, {
      title, explanation, line, values: totals, active: [selected],
      rows: labels.map((label, index) => ({ label, values: [totals[index], index === selected ? `đã chạy ${steps}` : 'đối chiếu cùng n'], active: index === selected ? [0, 1] : [] })),
      stats: { n, 'Mô hình đang chạy': labels[selected], 'Lần steps += 1': steps, ...extra }, result,
    });
    emit('Chọn thao tác cần đếm', 'Mỗi đơn vị ở đây là một lần thực hiện steps+=1. Các cột là số lần hoàn tất của bốn đoạn code với cùng n; bộ đếm theo dõi mô hình đang chọn.', 1);
    emit('Khởi tạo bộ đếm', 'steps=0. Kiểm tra if, điều khiển vòng lặp và phép gán khác không thuộc đơn vị đếm này; vì vậy đây không phải tổng số lệnh máy hay thời gian chạy.', 2);
    if (shape === 'constant') {
      steps++;
      emit('Thực hiện đúng một lần', `Nhánh constant làm steps+=1 một lần, kể cả n=${n}. Số lần không phụ thuộc n.`, 3);
    } else emit('Bỏ qua nhánh constant', 'shape khác constant nên phép tăng ở dòng 3 không chạy.', 3);
    emit(shape === 'linear' ? 'Chọn vòng lặp tuyến tính' : 'Kiểm tra nhánh linear', shape === 'linear' ? `i sẽ đi từ 0 đến ${n - 1}; mỗi lượt làm một thao tác được đếm.` : 'Không chọn linear nên toàn bộ thân nhánh bị bỏ qua.', 4);
    if (shape === 'linear') {
      for (let i = 0; i < n; i++) {
        steps++;
        emit(`i=${i}: thao tác thứ ${steps}`, `Mỗi giá trị i hợp lệ tạo đúng một lần tăng. Sau lượt này đã xử lý ${steps}/${n} lượt.`, 5, { i });
      }
      emit('Vòng tuyến tính kết thúc', `i=${n} làm i<n sai. ${n} lượt tạo ${steps} thao tác được đếm.`, 5, { i: n });
    }
    emit(shape === 'quadratic' ? 'Chọn hai vòng lồng nhau' : 'Kiểm tra nhánh quadratic', shape === 'quadratic' ? `Với mỗi i trong ${n} giá trị, j chạy đủ ${n} lượt. Tổng là n×n, không phải n+n.` : 'Nhánh quadratic không được chọn nên không chạy hai vòng bên trong.', 7);
    if (shape === 'quadratic') {
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          steps++;
          emit(`Cặp (i=${i}, j=${j})`, `Dòng 9 chạy cho cặp chỉ mục này. Đã đếm ${steps}/${n * n} cặp; khi j hết vòng, nó được khởi tạo lại bằng 0 cho i tiếp theo.`, 9, { i, j });
        }
      }
    }
    emit(shape === 'logarithmic' ? 'Chọn vòng chia đôi' : 'Kiểm tra nhánh logarithmic', shape === 'logarithmic' ? 'size bắt đầu từ n; sau mỗi lượt lấy phần nguyên của size/2 và dừng khi size≤1.' : 'Không chọn logarithmic nên vòng chia đôi bị bỏ qua.', 12);
    if (shape === 'logarithmic') {
      for (let size = n; size > 1; size = Math.floor(size / 2)) {
        emit(`size=${size}: điều kiện đúng`, `size>1 nên tiếp tục. Sau thao tác trong thân, phần cập nhật for sẽ đưa size về ${Math.floor(size / 2)}.`, 13, { size });
        steps++;
        emit(`Đếm lượt chia đôi thứ ${steps}`, 'Dòng 14 tăng bộ đếm một lần. Chia đôi làm quy mô còn lại giảm nhanh hơn việc trừ đi 1.', 14, { size });
      }
      emit('Vòng chia đôi kết thúc', n <= 1 ? `n=${n} không lớn hơn 1 nên thân for không chạy.` : `Cần ${logarithmic} lượt để size không còn lớn hơn 1. Với n≥1, số lượt chính xác là floor(log₂ n).`, 13, { size: n <= 1 ? n : 1 });
    }
    emit('Trả số thao tác chính xác', `Mô hình ${labels[selected]} với n=${n} trả ${steps}. Big-O mô tả xu hướng tăng khi n lớn; ${steps} là số đếm cho đầu vào cụ thể và đơn vị đếm cụ thể này.`, 17, {}, steps);
    return frames;
  },
  explain: [
    { title: 'Định nghĩa một đơn vị trước khi đếm', body: 'Bộ đếm chỉ tăng ở steps+=1. Nhánh constant luôn tăng 1 lần; linear tăng n lần; quadratic tăng n² lần; logarithmic tăng floor(log₂ n) lần khi n≥1 và 0 lần khi n=0. Chi phí điều khiển không nằm trong số đếm, nhưng không làm đổi lớp tăng trưởng của các ví dụ này.' },
    { title: 'Hai vòng chưa chắc là bình phương', body: 'Hai vòng nối tiếp, mỗi vòng n lượt, cho 2n thao tác và thuộc O(n). Hai vòng lồng, mỗi lượt ngoài chạy lại đủ n lượt trong, cho n×n thao tác. Hãy xét số lần chạy thực tế của thân vòng, không đếm số từ khóa for.' },
    { title: 'Big-O không phải đồng hồ', body: 'O(n) là một cận tăng trưởng tiệm cận. Nó không nói đoạn code nhanh hơn mọi đoạn O(n²) ở mọi n, cũng không cho thời gian theo mili giây. Hằng số, bố trí dữ liệu và hệ thống thực thi vẫn ảnh hưởng thời gian thực.' },
    { title: 'Đầu vào nhỏ và miền hợp lệ', body: 'Ở n=0 hoặc n=1, vài bộ đếm trùng nhau; điều đó không khiến các lớp tăng trưởng giống nhau. Chia đôi số nguyên lấy floor nên n=5 đi 5→2→1, đúng 2 lượt. Miền n được giới hạn nhỏ để giữ trace dễ đọc; phân tích Big-O xét n tăng ngoài phần minh họa này.' },
  ],
  challenge: {
    question: 'Hai vòng for nối tiếp, mỗi vòng duyệt n phần tử và làm O(1) việc mỗi lượt, có độ phức tạp nào?',
    options: ['O(1)', 'O(log n)', 'O(n)', 'O(n²)'], answer: 2,
    explanation: 'Tổng là n+n=2n. Bỏ hệ số hằng trong phân tích tiệm cận cho O(n); chỉ lồng hai vòng đủ n lượt mới tạo n² lượt.',
  },
};

const stateMachines: LabLesson = {
  id: 'state-machines', track: 'foundations', group: 'abstraction',
  title: 'Máy trạng thái & chuỗi sự kiện', subtitle: 'Một sự kiện có nghĩa tùy trạng thái hiện tại',
  summary: 'Vận hành cửa xoay có khóa, mở và báo động. Theo dõi hàm chuyển trạng thái qua vé trả trước, lượt đi qua và thao tác reset.',
  tags: ['State', 'Event', 'Transition'], difficulty: 'Cơ bản', minutes: 15, kind: 'states',
  code: `type Door = "locked" | "unlocked" | "alarm";
type DoorEvent = "coin" | "push" | "reset";
function transition(state: Door, event: DoorEvent): Door {
  if (event === "reset") return "locked";
  if (state === "locked" && event === "coin") return "unlocked";
  if (state === "unlocked" && event === "push") return "locked";
  if (state === "locked" && event === "push") return "alarm";
  return state;
}
function replay(events: DoorEvent[], initial: Door) {
  let state = initial;
  for (const event of events) {
    state = transition(state, event);
  }
  return state;
}`,
  inputs: [
    { key: 'initial', label: 'Trạng thái ban đầu', default: 'locked', type: 'select', options: [{ value: 'locked', label: 'Đang khóa' }, { value: 'unlocked', label: 'Đã mở' }, { value: 'alarm', label: 'Báo động' }] },
    { key: 'events', label: 'Chuỗi sự kiện', default: 'coin, push, push, reset, coin, push', hint: 'Tối đa 8 sự kiện: coin (trả vé), push (đi qua), reset. Để trống để không phát sự kiện.' },
  ],
  presets: [
    { label: 'Đi qua, báo động rồi khôi phục', values: { initial: 'locked', events: 'coin, push, push, reset, coin, push' } },
    { label: 'Báo động bỏ qua coin', values: { initial: 'locked', events: 'push, coin, push, reset' } },
    { label: 'Trả vé hai lần', values: { initial: 'locked', events: 'coin, coin, push' } },
    { label: 'Không có sự kiện', values: { initial: 'unlocked', events: '' } },
  ],
  build(input) {
    const initial = choice(input.initial, ['locked', 'unlocked', 'alarm'] as const, 'Trạng thái ban đầu');
    type Door = typeof initial;
    const events = input.events.trim() ? input.events.trim().split(/[\s,;]+/) : [];
    if (events.length > 8) throw new Error('Dùng tối đa 8 sự kiện để quan sát rõ từng lần chuyển.');
    for (const event of events) choice(event, ['coin', 'push', 'reset'] as const, `Sự kiện “${event}”`);
    const labels: Record<Door, string> = { locked: 'ĐANG KHÓA', unlocked: 'ĐÃ MỞ', alarm: 'BÁO ĐỘNG' };
    const frames: TraceFrame[] = [];
    let state: Door = initial;
    let processed = 0;
    const emit = (title: string, explanation: string, line: number, event = '—', from?: Door, to?: Door, result?: string) => {
      const edges: TraceEdge[] = [
        { from: 'locked', to: 'unlocked', label: 'coin' },
        { from: 'unlocked', to: 'locked', label: 'push / reset' },
        { from: 'locked', to: 'alarm', label: 'push' },
        { from: 'alarm', to: 'locked', label: 'reset' },
      ];
      if (from && to) {
        const existing = edges.find(edge => edge.from === from && edge.to === to);
        if (existing) existing.active = true;
        else edges.push({ from, to, label: event, active: true });
      }
      record(frames, {
        title, explanation, line,
        nodes: [
          { id: 'locked', label: labels.locked, x: 120, y: 170, tone: state === 'locked' ? 'active' : 'muted' },
          { id: 'unlocked', label: labels.unlocked, x: 460, y: 65, tone: state === 'unlocked' ? 'active' : 'muted' },
          { id: 'alarm', label: labels.alarm, x: 460, y: 280, tone: state === 'alarm' ? 'danger' : 'muted' },
        ], edges,
        rows: events.map((value, index) => ({ label: `Sự kiện ${index + 1}`, values: [value, index < processed ? 'đã xử lý' : index === processed ? 'tiếp theo' : 'đang chờ'], active: index === processed && processed < events.length ? [0] : [] })),
        stats: { 'Trạng thái hiện tại': labels[state], 'Sự kiện': event, 'Đã xử lý': `${processed}/${events.length}`, ...(to ? { 'Giá trị hàm chuyển trả': labels[to] } : {}) }, result,
      });
    };
    emit('Khởi tạo trạng thái', `state=${initial}. Mô hình chỉ giữ một trạng thái hiện tại; chuỗi đầu vào có ${events.length} sự kiện và được xử lý theo đúng thứ tự.`, 11);
    for (const event of events) {
      const from = state;
      emit(`Nhận sự kiện ${event}`, `Sự kiện thứ ${processed + 1} được đưa vào khi cửa đang ${labels[state].toLowerCase()}. Chưa đổi state ở dòng for.`, 12, event);
      emit('Gọi hàm chuyển trạng thái', 'transition nhận trạng thái và sự kiện như dữ liệu đầu vào. Hàm trả trạng thái tiếp theo, không tự gán lại biến state của replay.', 3, event);
      let next: Door = state;
      let line = 8;
      let reason = 'Không có quy tắc đặc biệt nào khớp, nên trả nguyên trạng thái. Sự kiện này không được giữ lại để dùng ở lần sau.';
      if (event === 'reset') { next = 'locked'; line = 4; reason = 'reset được kiểm tra trước, nên từ mọi trạng thái đều trở về locked.'; }
      else if (state === 'locked' && event === 'coin') { next = 'unlocked'; line = 5; reason = 'Đang khóa và nhận coin: cho phép đúng lượt đi qua tiếp theo.'; }
      else if (state === 'unlocked' && event === 'push') { next = 'locked'; line = 6; reason = 'Đang mở và có lượt đi qua: khóa lại sau lượt đó.'; }
      else if (state === 'locked' && event === 'push') { next = 'alarm'; line = 7; reason = 'Đẩy cửa khi chưa mở kích hoạt báo động. Chỉ reset mới thoát được trạng thái alarm trong mô hình này.'; }
      emit(`Hàm chuyển trả ${next}`, reason + ' Trạng thái lưu trong replay chưa đổi cho đến khi phép gán ở dòng 13 hoàn tất.', line, event, from, next);
      state = next; processed++;
      emit(from === next ? 'Giữ nguyên trạng thái' : `${labels[from]} → ${labels[next]}`, `Dòng 13 nhận giá trị trả về và cập nhật state=${state}. ${processed < events.length ? 'Sự kiện tiếp theo sẽ được diễn giải dựa trên trạng thái mới này.' : 'Đã xử lý hết chuỗi sự kiện.'}`, 13, event, from, next);
    }
    emit('Trả trạng thái cuối cùng', events.length ? `Sau ${events.length} sự kiện, cửa ở trạng thái ${labels[state].toLowerCase()}. Đổi thứ tự sự kiện có thể thay đổi kết quả dù tập sự kiện giữ nguyên.` : `Không có sự kiện nên vòng for không chạy. Hàm trả nguyên trạng thái ban đầu: ${labels[state].toLowerCase()}.`, 15, '—', undefined, undefined, labels[state]);
    return frames;
  },
  explain: [
    { title: 'Trạng thái ghi nhớ điều gì?', body: 'locked, unlocked và alarm tóm tắt những thông tin cần cho quyết định kế tiếp. push khi unlocked là một lượt đi qua hợp lệ; push khi locked gây báo động. Chỉ nhìn tên sự kiện mà bỏ trạng thái hiện tại sẽ không đủ để chọn hành vi.' },
    { title: 'Hàm chuyển cần bao phủ mọi cặp đầu vào', body: 'transition(state,event) trả một trạng thái cho mọi cặp hợp lệ. reset luôn khóa lại. coin lúc đã mở hoặc đang báo động bị bỏ qua; không cộng dồn số lượt. Đây là quy tắc được chọn cho bài học, không phải mô tả bắt buộc của mọi thiết bị cửa xoay.' },
    { title: 'Sự kiện có thứ tự', body: 'Từ locked, coin rồi push kết thúc ở locked; push rồi coin kết thúc ở alarm. Bộ xử lý sự kiện phải giữ thứ tự thích hợp. Các sự kiện chưa được hỗ trợ bị báo lỗi ở đầu vào thay vì bị âm thầm diễn giải thành một lệnh khác.' },
    { title: 'Từ cửa xoay đến phần mềm', body: 'Vòng đời đơn hàng, parser và kết nối mạng đều có thể mô tả bằng trạng thái, sự kiện và quy tắc chuyển. Một sơ đồ tốt giúp tìm nhánh thiếu, sự kiện lặp và đường khôi phục lỗi. Bài này xử lý sự kiện đồng bộ, tất định; không giả lập thời gian, phần cứng hay nhiều sự kiện đồng thời.' },
  ],
  challenge: {
    question: 'Bắt đầu ở locked, chuỗi push, coin đưa cửa đến trạng thái nào theo đúng code này?',
    options: ['locked', 'unlocked', 'alarm', 'Tùy thời gian giữa hai sự kiện'], answer: 2,
    explanation: 'push khi locked chuyển sang alarm. coin trong alarm không khớp quy tắc mở cửa nên trả lại alarm; chỉ reset mới khôi phục.',
  },
};

export const FOUNDATION_LESSONS: LabLesson[] = [
  executionTrace, variablesMutation, arraysIndexing, loopsInvariants,
  recursionCallStack, bigO, stateMachines,
];
