import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Node = 'fd' | 'oft' | 'inode' | 'page' | 'dir' | 'dinode' | 'dblock' | 'reader';

interface S {
  procAlive: boolean;
  procState: 'RUNNING' | 'BLOCKED' | 'EXITED' | 'CHẾT';
  fds: [string, string][];
  oft: null | { offset: number; refs: number };
  inode: null | { size: number; blocks: number[]; dirty: boolean };
  page: null | { lines: string[]; dirty: boolean };
  disk: { size: number; blocks: number[]; data: string[] };
  reader: null | { lines: string[]; note: string };
  active: Node[];
  call: string;
  ret: string;
  crashed: boolean;
  rebooted: boolean;
  written: number;
  clock: string;
  clientMsg: string;
}

const REC = ['order#1', 'order#2'];

const APP_C = `#include <fcntl.h>
#include <unistd.h>

int main(void) {
    int fd = open("/data/orders.log", O_WRONLY | O_APPEND);
    write(fd, "order#1\\n", 8);    // trả về 8 ngay: dữ liệu mới ở page cache
    write(fd, "order#2\\n", 8);
    if (USE_FSYNC)
        fsync(fd);                 // chờ tới khi dữ liệu thật sự nằm trên đĩa
    close(fd);                     // close() KHÔNG ghi gì xuống đĩa
    reply_to_client("Đã lưu đơn hàng!");
    return 0;
}
`;

const KERNEL_TXT = `open():  "/data/orders.log" → thư mục /data → inode 42
         tạo mục mới trong open file table (offset = 0, cờ)
         gán fd nhỏ nhất còn trống trong fd table → trả về 3
write(): fd 3 → open file → inode 42 → trang trong page cache
         chép byte vào trang, đánh dấu DIRTY, offset += n
fsync(): ghi mọi trang DIRTY của file xuống block trên đĩa
         ghi inode (size, danh sách block), chờ đĩa xác nhận
close(): bỏ fd, giảm refcount của open file. Không flush.
nền:     flusher của kernel tự ghi trang dirty sau ~30 giây
crash:   RAM mất sạch: page cache, open file table, fd đều mất
`;

const CRASH_NAME: Record<string, string> = {
  none: 'không mất điện',
  write: 'mất điện ngay sau write()',
  end: 'mất điện sau khi trả lời khách',
};

function build(inputs: Record<string, unknown>) {
  const useFsync = Boolean(inputs.fsync ?? true);
  const crash = String(inputs.crash ?? 'end');

  const r = recorder<S>({
    procAlive: true,
    procState: 'RUNNING',
    fds: [
      ['0', 'tty (stdin)'],
      ['1', 'tty (stdout)'],
      ['2', 'tty (stderr)'],
    ],
    oft: null,
    inode: null,
    page: null,
    disk: { size: 0, blocks: [], data: [] },
    reader: null,
    active: [],
    call: '',
    ret: '',
    crashed: false,
    rebooted: false,
    written: 0,
    clock: 't = 0',
    clientMsg: '',
  });
  const s = r.state;

  r.step({
    title: 'Ghi đơn hàng vào file log',
    note: (
      <>
        <p>
          Một service nhận đơn hàng và ghi mỗi đơn thành một dòng vào <code>/data/orders.log</code> (file đã có sẵn, đang rỗng). Ghi xong thì
          trả lời khách “Đã lưu”. Câu hỏi của bài: <b>lúc trả lời khách, đơn hàng đã thật sự nằm trên đĩa chưa?</b>
        </p>
        <p>
          Phía trên là những gì nằm trong <b>RAM</b> (tiến trình và các bảng của kernel), phía dưới là <b>ổ đĩa</b>. Mất điện thì mọi thứ trong
          RAM biến mất, chỉ đĩa còn lại. Kịch bản: fsync <b>{useFsync ? 'bật' : 'tắt'}</b>, {CRASH_NAME[crash]}.
        </p>
      </>
    ),
    code: 'app.c:4-5',
    log: log.app(`fsync=${useFsync ? 'on' : 'off'}, crash=${crash}`),
  });

  /* ---------- open ---------- */
  r.step(
    {
      title: 'open(): tra đường dẫn ra inode 42',
      note: (
        <>
          <p>
            Kernel đi theo đường dẫn từ <code>/</code> xuống thư mục <code>/data</code>, tìm tên <code>orders.log</code> và thấy nó trỏ tới{' '}
            <b>inode 42</b>. Thư mục thực chất chỉ là một file đặc biệt chứa các cặp “tên → số inode”. Linux còn giữ <b>dentry cache</b> để
            lần tra sau không phải đọc thư mục từ đĩa.
          </p>
          <p>
            <b>Inode</b> là “hồ sơ” của file: kích thước, quyền, thời gian sửa, và danh sách block trên đĩa chứa dữ liệu. Tên file{' '}
            <i>không</i> nằm trong inode. Kernel nạp inode vào <b>inode cache</b> trong RAM.
          </p>
        </>
      ),
      code: 'kernel.txt:1',
      log: log.os('namei("/data/orders.log") → inode 42'),
    },
    () => {
      s.active = ['dir', 'dinode', 'inode'];
      s.inode = { size: 0, blocks: [], dirty: false };
      s.call = 'open("/data/orders.log", O_WRONLY|O_APPEND)';
      s.ret = '';
    },
  );
  r.step(
    {
      title: 'open(): tạo mục trong open file table',
      note: (
        <p>
          Kernel tạo một mục <b>open file</b> (#7) ghi lại <i>phiên mở</i> này: mở để ghi, chế độ append, <b>offset</b> hiện tại = 0, và con
          trỏ tới inode 42. Hai tiến trình mở cùng một file sẽ có hai mục open file khác nhau (offset riêng) nhưng chung một inode.
        </p>
      ),
      code: 'kernel.txt:2',
      log: log.os('open file #7: offset=0, O_WRONLY|O_APPEND'),
    },
    () => {
      s.active = ['oft', 'inode'];
      s.oft = { offset: 0, refs: 1 };
    },
  );
  r.step(
    {
      title: 'open() trả về fd = 3',
      note: (
        <>
          <p>
            Mỗi tiến trình có một <b>fd table</b>: mảng nhỏ mà mỗi ô trỏ tới một mục open file. fd 0, 1, 2 đã dùng cho stdin/stdout/stderr,
            nên kernel lấy ô trống nhỏ nhất: <b>3</b>.
          </p>
          <p>
            Con số 3 là tất cả những gì code của bạn cầm. Cũng như socket (bài{' '}
            <a href="#/lesson/socket-api">Socket API</a>): “mọi thứ là file”, và fd chỉ là chỉ số vào bảng của kernel.
          </p>
        </>
      ),
      code: 'app.c:5',
      log: log.os('open() = 3'),
    },
    () => {
      s.active = ['fd', 'oft'];
      s.fds.push(['3', '→ open file #7']);
      s.ret = '= 3';
    },
  );

  /* ---------- write ---------- */
  REC.forEach((rec, i) => {
    if (i === 0) {
      r.step(
        {
          title: 'write(): fd 3 → open file → inode',
          note: (
            <p>
              <code>write(3, "order#1\n", 8)</code>: kernel lấy ô 3 trong fd table, tới open file #7 (biết offset và chế độ append), tới inode
              42. Vì là append, offset ghi = cuối file = 0.
            </p>
          ),
          code: 'kernel.txt:4',
          log: log.os('write(3, 8 bytes): fd 3 → #7 → inode 42'),
        },
        () => {
          s.active = ['fd', 'oft', 'inode'];
          s.call = 'write(3, "order#1\\n", 8)';
          s.ret = '';
        },
      );
    }
    r.step(
      {
        title: `write() chép "${rec}" vào page cache, trả về 8`,
        note:
          i === 0 ? (
            <>
              <p>
                Kernel <b>không</b> ghi thẳng xuống đĩa. Nó tìm trang 4 KB của file trong <b>page cache</b> (chưa có thì cấp một trang), chép 8
                byte vào đó và đánh dấu trang <b>DIRTY</b> (khác với đĩa). Inode trong RAM cập nhật size = 8, offset = 8.
              </p>
              <p>
                Rồi <code>write()</code> trả về <b>8</b> ngay, chỉ mất vài micro giây. Ổ đĩa vẫn trống trơn. Ghi đĩa từng lần nhỏ thế này sẽ rất
                chậm; gom lại ghi sau mới hiệu quả.
              </p>
              <p className="muted">
                Ngoại lệ: khi lượng dirty vượt <code>vm.dirty_ratio</code>, kernel bắt chính tiến trình đang <code>write()</code> chờ ghi
                bớt xuống đĩa. Lúc đó write() cũng chậm như ghi đĩa.
              </p>
            </>
          ) : (
            <p>
              Lần ghi thứ hai đi cùng đường: chép vào cùng trang trong page cache, size = 16, offset = 16, trả về 8. Đĩa{' '}
              <b>vẫn rỗng</b>.
            </p>
          ),
        code: i === 0 ? 'app.c:6' : 'app.c:7',
        log: [log.os(`page cache: +8 bytes, DIRTY`), log.app('write() = 8')],
      },
      () => {
        s.active = ['page', 'inode'];
        s.call = `write(3, "${rec}\\n", 8)`;
        s.ret = '= 8';
        s.page = { lines: [...(s.page?.lines ?? []), rec], dirty: true };
        s.inode = { ...s.inode!, size: (i + 1) * 8, dirty: true };
        s.oft = { ...s.oft!, offset: (i + 1) * 8 };
        s.written += 8;
        s.clock = `t = ${i + 1} µs`;
      },
    );
  });

  /* ---------- tiến trình khác đọc ---------- */
  r.step(
    {
      title: 'Tiến trình khác đọc file: thấy đủ 2 dòng',
      note: (
        <>
          <p>
            Một tiến trình khác chạy <code>cat /data/orders.log</code>. Nó có fd và open file riêng, nhưng dẫn tới cùng inode 42 và cùng trang
            trong page cache. Nó đọc được đủ 2 dòng, dù đĩa chưa có byte nào.
          </p>
          <p className="muted">
            Đây là lý do “ghi rồi đọc lại thấy đúng” không chứng minh được dữ liệu đã an toàn: cả hai đều chỉ chạm vào RAM.
          </p>
        </>
      ),
      code: 'kernel.txt:4',
      log: log.os('cat: read() trúng page cache'),
    },
    () => {
      s.active = ['reader', 'page'];
      s.reader = { lines: [...REC], note: 'đọc từ page cache' };
      s.call = 'read() của tiến trình cat';
      s.ret = '= 16';
    },
  );

  const doCrash = (when: string): void => {
    r.step(
      {
        title: '⚡ Mất điện!',
        note: (
          <>
            <p>
              {when} Máy tắt phụt. Mọi thứ trong RAM biến mất: tiến trình, fd table, open file table, inode cache và <b>page cache</b>, gồm cả
              trang DIRTY chưa kịp ghi.
            </p>
            <p>Thứ duy nhất còn lại là những gì đã thực sự nằm trên đĩa.</p>
          </>
        ),
        log: log.warn('POWER LOSS: RAM mất sạch'),
      },
      () => {
        s.crashed = true;
        s.clock = 'mất điện';
        s.procAlive = false;
        s.procState = 'CHẾT';
        s.oft = null;
        s.inode = null;
        s.page = null;
        s.reader = null;
        s.active = [];
        s.call = '';
        s.ret = '';
        s.fds = [];
      },
    );
    const ok = s.disk.size >= 16;
    r.step(
      {
        title: ok ? 'Khởi động lại: đủ 2 đơn hàng' : 'Khởi động lại: file rỗng, mất 2 đơn hàng',
        note: ok ? (
          <p>
            Sau khi khởi động lại, đọc file thì kernel phải lấy từ đĩa (page cache trống). Inode 42 trên đĩa ghi size = 16, block 1207 chứa đủ 2
            dòng. Đơn hàng an toàn, đúng như lời đã hứa với khách.
          </p>
        ) : (
          <>
            <p>
              Inode 42 trên đĩa vẫn ghi <b>size = 0</b>, không có block dữ liệu nào. <code>cat</code> in ra file rỗng.
              {s.clientMsg ? (
                <>
                  {' '}
                  Nhưng khách đã nhận được câu <b>“{s.clientMsg}”</b>: service đã nói dối mà không hề biết.
                </>
              ) : (
                ' Cả hai lần write() đều đã trả về thành công, vậy mà dữ liệu không còn.'
              )}
            </p>
            <p>
              <code>write()</code> thành công chỉ có nghĩa “kernel đã nhận dữ liệu vào RAM”. Muốn chắc dữ liệu sống sót sau mất điện, phải{' '}
              <code>fsync()</code> trước khi báo thành công.
            </p>
          </>
        ),
        code: ok ? 'kernel.txt:6-7' : 'kernel.txt:10',
        log: ok ? log.ok('sau reboot: orders.log = 16 bytes') : log.warn('sau reboot: orders.log = 0 bytes, mất 2 đơn'),
      },
      () => {
        s.rebooted = true;
        s.clock = 'sau reboot';
        s.active = ['dinode', 'dblock', 'reader'];
        s.reader = { lines: [...s.disk.data], note: 'sau reboot, đọc từ đĩa' };
        s.procState = 'CHẾT';
      },
    );
  };

  /* ---------- crash ngay sau write ---------- */
  if (crash === 'write') {
    doCrash(useFsync ? 'Ngay sau hai lần write(), trước khi kịp gọi fsync().' : 'Ngay sau hai lần write().');
    summary();
    return r.frames;
  }

  /* ---------- fsync ---------- */
  const flush = (who: 'fsync' | 'flusher') => {
    r.step(
      {
        title: who === 'fsync' ? 'fsync(): ghi trang dirty xuống block 1207' : 'Flusher: ghi trang dirty xuống block 1207',
        note:
          who === 'fsync' ? (
            <>
              <p>
                <code>fsync(3)</code> yêu cầu kernel: “đừng trả về cho tới khi mọi dữ liệu của file này nằm trên đĩa”. Kernel cấp một block trống
                (1207; ext4 cấp block muộn tới lúc này, gọi là <i>delayed allocation</i>) và gửi lệnh ghi trang 4 KB xuống SSD. Tiến trình <b>BLOCKED</b> trong lúc chờ: cỡ 0,1–10 ms, gấp hàng nghìn lần một lệnh
                write().
              </p>
            </>
          ) : (
            <p>
              Khoảng 30 giây sau (<code>vm.dirty_expire_centisecs</code> = 3000; flusher thức dậy mỗi 5 giây theo{' '}
              <code>vm.dirty_writeback_centisecs</code>), luồng flusher của kernel thấy trang đã dirty quá lâu và tự ghi xuống đĩa. Không ai chờ
              nó, và không ai được báo khi nó xong.
            </p>
          ),
        code: who === 'fsync' ? 'app.c:9' : 'kernel.txt:9',
        log: log.os('block 1207 ← trang 0 của inode 42'),
      },
      () => {
        s.active = ['page', 'dblock'];
        if (who === 'fsync') {
          s.procState = 'BLOCKED';
          s.call = 'fsync(3)';
          s.ret = '… chờ đĩa';
          s.clock = 't ≈ 2 ms';
        } else {
          s.call = '[kworker/flush]';
          s.ret = '';
          s.clock = 't ≈ 30 s';
        }
        s.disk.data = [...REC];
        s.disk.blocks = [1207];
        s.inode = s.inode ? { ...s.inode, blocks: [1207] } : s.inode;
      },
    );
    r.step(
      {
        title: who === 'fsync' ? 'fsync(): ghi inode, đĩa xác nhận, trả về 0' : 'Flusher: ghi inode, xong',
        note: (
          <>
            <p>
              Chỉ có block dữ liệu chưa đủ: inode trên đĩa còn ghi size = 0 và chưa biết block 1207. Kernel ghi inode mới (size = 16, block
              [1207]), thường qua <b>journal</b> của file system để không hỏng giữa chừng, rồi yêu cầu SSD xả cache nội bộ của nó.
            </p>
            {who === 'fsync' && (
              <p>
                Khi đĩa xác nhận, <code>fsync()</code> trả về <b>0</b>. Trang trong page cache giờ <b>sạch</b> (giống đĩa). Từ đây mất điện cũng
                không mất 2 dòng này.
              </p>
            )}
          </>
        ),
        code: who === 'fsync' ? 'kernel.txt:6-7' : 'kernel.txt:7,9',
        log: who === 'fsync' ? [log.os('inode 42: size=16, blocks=[1207]'), log.ok('fsync() = 0')] : log.ok('writeback xong'),
      },
      () => {
        s.active = ['inode', 'dinode'];
        s.disk.size = 16;
        s.inode = s.inode ? { ...s.inode, dirty: false } : s.inode;
        s.page = s.page ? { ...s.page, dirty: false } : s.page;
        if (who === 'fsync') {
          s.procState = 'RUNNING';
          s.ret = '= 0';
          s.clock = 't ≈ 4 ms';
        }
      },
    );
  };
  if (useFsync) flush('fsync');

  /* ---------- close + trả lời ---------- */
  r.step(
    {
      title: 'close(3): bỏ fd, không flush',
      note: (
        <p>
          <code>close()</code> xoá ô 3 khỏi fd table, giảm refcount của open file #7 về 0 nên mục này bị huỷ. Inode và page cache vẫn ở lại trong
          RAM để lần sau đọc nhanh. {useFsync ? '' : <b>Trang vẫn DIRTY: close() không hề ghi xuống đĩa.</b>} Đây là hiểu nhầm rất phổ biến.
        </p>
      ),
      code: 'app.c:10',
      log: log.os('close(3) = 0'),
    },
    () => {
      s.active = ['fd', 'oft'];
      s.fds = s.fds.filter((f) => f[0] !== '3');
      s.oft = null;
      s.call = 'close(3)';
      s.ret = '= 0';
      s.reader = null;
    },
  );
  r.step(
    {
      title: 'Trả lời khách: “Đã lưu đơn hàng!”',
      note: (
        <p>
          Service trả lời khách và thoát.{' '}
          {useFsync
            ? 'Lời hứa này đúng: fsync() đã xác nhận dữ liệu nằm trên đĩa.'
            : 'Lời hứa này mới chỉ đúng một nửa: 16 byte vẫn chỉ nằm trong page cache, chờ kernel ghi xuống “lúc nào tiện”.'}
        </p>
      ),
      code: 'app.c:11-12',
      log: log.app('reply: "Đã lưu đơn hàng!"'),
    },
    () => {
      s.active = [];
      s.clientMsg = 'Đã lưu đơn hàng!';
      s.procState = 'EXITED';
      s.procAlive = false;
      s.fds = [];
      s.call = '';
      s.ret = '';
    },
  );

  if (crash === 'end') {
    doCrash(useFsync ? 'Một giây sau khi trả lời khách.' : 'Một giây sau khi trả lời khách, trước khi kernel kịp tự ghi xuống đĩa.');
  } else if (!useFsync) {
    flush('flusher');
  }
  summary();
  return r.frames;

  function summary() {
    const safe = s.disk.size >= 16;
    const lines: ReactNode = safe ? (
      <p>
        Dữ liệu an toàn trên đĩa.{' '}
        {useFsync
          ? 'Nhờ fsync() trước khi trả lời, service chỉ hứa điều nó chắc chắn.'
          : 'Nhưng chỉ nhờ may mắn: suốt ~30 giây trước khi flusher chạy, một lần mất điện là mất đơn.'}
      </p>
    ) : (
      <p>
        Mất <b>2 đơn hàng</b>. {useFsync ? 'Mất điện xảy ra trước khi fsync() kịp chạy; may là service cũng chưa kịp báo khách.' : 'Thiếu fsync() nên lời hứa với khách không có gì bảo đảm.'}
      </p>
    );
    r.step(
      {
        title: safe ? 'Tổng kết: dữ liệu đã bền vững' : 'Tổng kết: write() thành công vẫn có thể mất',
        note: (
          <>
            {lines}
            <p>
              Đường đi của dữ liệu: <b>fd</b> → <b>open file</b> (offset) → <b>inode</b> (size, block) → <b>page cache</b> (RAM, DIRTY) →{' '}
              <b>block trên đĩa</b>. Chỉ bước cuối mới sống sót qua mất điện.
            </p>
            <p>
              Thử đổi <b>Inputs</b>: tắt/bật fsync và chọn thời điểm mất điện. Thử “không mất điện” khi tắt fsync để thấy flusher của kernel tự
              ghi sau ~30 giây.
            </p>
          </>
        ),
        code: 'app.c:8-9',
        log: safe ? log.ok('orders.log trên đĩa: 16 bytes') : log.warn('orders.log trên đĩa: 0 bytes'),
      },
      () => {
        s.active = [];
      },
    );
  }
}

/* ---------------- Hiển thị ---------------- */

function KV({
  title,
  rows,
  tone,
  active,
  gone,
}: {
  title: string;
  rows: [ReactNode, ReactNode][];
  tone: Tone;
  active?: boolean;
  gone?: string;
}) {
  return (
    <div
      className={`minitable tone-${tone}`}
      style={{ height: '100%', boxSizing: 'border-box', outline: active ? `2.5px solid var(--c-${tone})` : 'none', outlineOffset: -3 }}
    >
      <div className="minitable-title">{title}</div>
      <div style={{ padding: '3px 8px' }}>
        {gone ? (
          <div style={{ color: 'var(--muted)', fontStyle: 'italic' }}>{gone}</div>
        ) : (
          rows.map(([k, v], i) => (
            <div key={i} style={{ display: 'flex', gap: 6, lineHeight: 1.35 }}>
              <span style={{ color: 'var(--muted)', whiteSpace: 'nowrap', minWidth: 62 }}>{k}</span>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {v}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const a = (n: Node) => s.active.includes(n);
  const ramGone = s.crashed ? (s.rebooted ? '(trống sau reboot)' : '(mất)') : undefined;

  return (
    <Stage label="File system: fd, inode và page cache">
      {/* Tiến trình */}
      <Box x={20} y={48} w={220} h={200} title="Tiến trình service" sub="pid 812" tone="app" dim={!s.procAlive} active={a('fd')} />
      <Pill
        x={228 - (s.procState.length * 6.7 + 14)}
        y={72}
        anchor="start"
        text={s.procState}
        tone={s.procState === 'RUNNING' ? 'ok' : s.procState === 'BLOCKED' || s.procState === 'CHẾT' ? 'danger' : 'muted'}
        solid={s.procState !== 'EXITED'}
      />
      <Html x={32} y={104} w={196} h={136}>
        <KV
          title="fd table"
          tone="app"
          active={a('fd')}
          rows={s.fds.map(([k, v]) => [<b key="k">fd {k}</b>, v])}
          gone={s.fds.length === 0 ? (s.crashed ? '(mất)' : '(đã đóng hết)') : undefined}
        />
      </Html>

      {/* Tiến trình đọc */}
      <Box
        x={20}
        y={262}
        w={220}
        h={86}
        title={s.rebooted ? 'cat sau reboot' : 'Tiến trình khác'}
        sub="cat orders.log"
        tone="net"
        dim={!s.reader}
        active={a('reader')}
      >
        {s.reader && (
          <text x={12} y={68} fontSize={12} className="mono">
            {s.reader.lines.length ? s.reader.lines.join(' ') : '(file rỗng)'}
          </text>
        )}
      </Box>

      {/* Kernel */}
      <Box x={256} y={48} w={684} h={244} title="Kernel (trong RAM)" sub="mất sạch khi mất điện" tone="kernel" dim={s.crashed && !s.rebooted} />
      <Html x={270} y={102} w={200} h={128}>
        <KV
          title="Open file table"
          tone="kernel"
          active={a('oft')}
          gone={s.oft ? undefined : ramGone ?? '(chưa mở)'}
          rows={
            s.oft
              ? [
                  ['mục', '#7'],
                  ['offset', String(s.oft.offset)],
                  ['chế độ', 'ghi, append'],
                  ['inode', '42'],
                ]
              : []
          }
        />
      </Html>
      <Html x={490} y={102} w={200} h={128}>
        <KV
          title="Inode cache"
          tone="dns"
          active={a('inode')}
          gone={s.inode ? undefined : ramGone ?? '(chưa nạp)'}
          rows={
            s.inode
              ? [
                  ['inode', '42'],
                  ['size', String(s.inode.size)],
                  ['block', s.inode.blocks.length ? `[${s.inode.blocks.join(', ')}]` : '(chưa có)'],
                  ['trạng thái', s.inode.dirty ? 'DIRTY' : 'sạch'],
                ]
              : []
          }
        />
      </Html>
      <Html x={710} y={102} w={216} h={128}>
        <KV
          title="Page cache"
          tone={s.page?.dirty ? 'danger' : 'ok'}
          active={a('page')}
          gone={s.page ? undefined : ramGone ?? '(chưa có trang)'}
          rows={
            s.page
              ? [
                  ['trang', 'orders.log #0'],
                  ...s.page.lines.map((l, i) => [i === 0 ? 'dữ liệu' : '', `${l}⏎`] as [string, string]),
                  ['trạng thái', s.page.dirty ? 'DIRTY' : 'sạch (= đĩa)'],
                ]
              : []
          }
        />
      </Html>
      <Wire from={[240, 170]} to={[268, 170]} tone="app" arrow="end" active={a('fd') && a('oft')} />
      <Wire from={[472, 166]} to={[488, 166]} tone="kernel" arrow="end" active={a('oft') && a('inode')} />
      <Wire from={[692, 166]} to={[708, 166]} tone="dns" arrow="end" active={a('inode') && a('page')} />

      <Label x={270} y={262} size={13} mono>
        {s.call}
        {s.ret ? `  ${s.ret}` : ''}
      </Label>
      <Label x={926} y={262} size={13} anchor="end" tone="muted">
        {s.clock}
      </Label>
      {s.crashed && (
        <>
          <rect
            x={272}
            y={238}
            width={300}
            height={44}
            rx={10}
            className={s.rebooted ? 'tone-ok' : 'tone-danger'}
            style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }}
          />
          <Label x={422} y={267} size={20} anchor="middle" weight={700} tone={s.rebooted ? 'ok' : 'danger'}>
            {s.rebooted ? '↻ Đã khởi động lại' : '⚡ MẤT ĐIỆN: RAM đã bị xoá'}
          </Label>
        </>
      )}

      {/* Đĩa */}
      <Box x={256} y={308} w={684} h={180} title="Ổ đĩa (SSD)" sub="còn nguyên sau mất điện" tone="hw" />
      <Wire from={[590, 232]} to={[590, 358]} tone="dns" arrow="both" active={a('dinode')} />
      <Wire from={[818, 232]} to={[818, 358]} tone="hw" arrow="end" active={a('dblock')} />
      <Html x={270} y={360} w={200} h={116}>
        <KV
          title="Thư mục /data"
          tone="hw"
          active={a('dir')}
          rows={[
            ['orders.log', '→ inode 42'],
            ['app.conf', '→ inode 17'],
          ]}
        />
      </Html>
      <Html x={490} y={360} w={200} h={116}>
        <KV
          title="Inode 42 trên đĩa"
          tone="hw"
          active={a('dinode')}
          rows={[
            ['size', String(s.disk.size)],
            ['block', s.disk.blocks.length ? `[${s.disk.blocks.join(', ')}]` : '(không có)'],
            ['quyền', 'rw-r--r--'],
          ]}
        />
      </Html>
      <Html x={710} y={360} w={216} h={116}>
        <KV
          title="Block 1207"
          tone="hw"
          active={a('dblock')}
          rows={s.disk.data.length ? s.disk.data.map((l, i) => [i === 0 ? 'dữ liệu' : '', `${l}⏎`] as [string, string]) : [['', '(block trống)']]}
        />
      </Html>

      <Label x={480} y={520} anchor="middle" size={14}>
        write() đã trả về {s.written} byte · trong page cache (dirty): {s.page?.dirty ? s.page.lines.length * 8 : 0} byte · trên đĩa:{' '}
        {s.disk.size} byte
      </Label>
      {s.clientMsg && (
        <Label x={20} y={378} size={13} tone="app">
          Khách đã nhận:
        </Label>
      )}
      {s.clientMsg && (
        <Label x={20} y={398} size={14} tone="app" weight={700}>
          “{s.clientMsg}”
        </Label>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Ba tầng bảng giữa fd và dữ liệu</h2>
      <table>
        <thead>
          <tr>
            <th>Cấu trúc</th>
            <th>Thuộc về</th>
            <th>Chứa gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>fd table</td>
            <td>Mỗi tiến trình</td>
            <td>Ô số n trỏ tới một mục open file. fd chỉ là chỉ số.</td>
          </tr>
          <tr>
            <td>Open file table</td>
            <td>Kernel, mỗi lần open()</td>
            <td>Offset hiện tại, chế độ (đọc/ghi/append), trỏ tới inode.</td>
          </tr>
          <tr>
            <td>Inode</td>
            <td>Mỗi file trên đĩa</td>
            <td>Size, quyền, thời gian, danh sách block. Không chứa tên.</td>
          </tr>
          <tr>
            <td>Page cache</td>
            <td>Kernel, dùng chung</td>
            <td>Các trang 4 KB nội dung file đang ở RAM, sạch hoặc dirty.</td>
          </tr>
        </tbody>
      </table>
      <p>
        Vì có tầng open file ở giữa, sau <code>fork()</code> cha và con dùng chung một offset (cùng mục open file), còn hai lần{' '}
        <code>open()</code> riêng thì có offset riêng. Vì tên nằm trong thư mục chứ không trong inode, một file có thể có nhiều tên (hard link),
        và xoá file đang mở chỉ xoá tên: dữ liệu còn tới khi fd cuối cùng đóng.
      </p>

      <h2>Vì sao có page cache?</h2>
      <p>
        Đĩa chậm hơn RAM hàng nghìn lần. Page cache cho phép <code>write()</code> trả về ngay và gom nhiều lần ghi nhỏ thành một lần ghi lớn,
        còn <code>read()</code> lần hai thì trúng RAM. Cái giá: giữa lúc <code>write()</code> trả về và lúc dữ liệu xuống đĩa có một khoảng
        (mặc định tới ~30 giây trên Linux) mà mất điện là mất dữ liệu.
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>“write() trả về thành công là dữ liệu đã an toàn.”</b> Chỉ an toàn trước việc tiến trình crash, vì dữ liệu đã nằm trong kernel.
          Không an toàn trước mất điện hay kernel panic.
        </li>
        <li>
          <b>“close() sẽ flush.”</b> Không. Muốn bền vững phải <code>fsync()</code> (hoặc <code>fdatasync()</code>, hoặc mở với{' '}
          <code>O_SYNC</code>/<code>O_DSYNC</code>).
        </li>
        <li>
          <b>“fsync file là đủ.”</b> Khi tạo file mới hoặc đổi tên, còn phải fsync <i>thư mục</i> chứa nó, nếu không entry “tên → inode” có thể
          mất. Mẫu an toàn để thay file: ghi file tạm → fsync → rename → fsync thư mục.
        </li>
        <li>
          <b>“Ghi được thì fsync sẽ không lỗi.”</b> Lỗi I/O khi flusher ghi ngầm sẽ được báo ở lần fsync kế tiếp; bỏ qua giá trị trả về của
          fsync là bỏ qua mất dữ liệu. Tệ hơn, trên Linux sau một lần fsync lỗi, trang hỏng có thể đã bị đánh dấu sạch, nên gọi fsync lại
          có thể “thành công” giả. Vì vậy từ 2018 PostgreSQL chọn <b>dừng hẳn (PANIC)</b> và phục hồi từ WAL khi fsync lỗi.
        </li>
        <li>
          <b>“write(fd, buf, n) luôn ghi đủ n byte.”</b> Có thể ghi thiếu (short write) khi đĩa đầy, gặp signal, hoặc với socket/pipe. Luôn
          kiểm tra giá trị trả về và ghi tiếp phần còn lại.
        </li>
        <li>
          <b>“fsync xong là chắc chắn trên đĩa.”</b> Chỉ đúng nếu ổ đĩa không nói dối: ổ có cache ghi mà tắt lệnh flush (hoặc RAID
          controller không pin) có thể vẫn mất. Ổ SSD doanh nghiệp có tụ điện (power-loss protection) để fsync vừa nhanh vừa an toàn.
        </li>
      </ul>

      <h2>Trả lời câu hỏi tự kiểm tra</h2>
      <p>
        <i>“write() trả về thành công thì dữ liệu đã nằm trên đĩa chưa?”</i> <b>Chưa chắc.</b> Nó chỉ mới nằm trong page cache (RAM) của
        kernel. Dữ liệu sống sót nếu <i>tiến trình</i> crash, nhưng mất nếu <i>máy</i> mất điện hoặc kernel panic trước khi flusher ghi
        xuống (tới ~30 giây). Muốn chắc: <code>fsync()</code>/<code>fdatasync()</code> rồi mới báo thành công, chấp nhận trả giá 0,1–10 ms
        mỗi lần. Để đỡ tốn, database gom nhiều transaction vào một lần fsync (<b>group commit</b>).
      </p>

      <h2>Các cách ghi và đánh đổi</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Bền vững khi trả về?</th>
            <th>Dùng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>write()</code> thường
            </td>
            <td>Không, nằm ở page cache</td>
            <td>Log ứng dụng, file tạm, dữ liệu tạo lại được</td>
          </tr>
          <tr>
            <td>
              <code>write()</code> + <code>fsync()</code>
            </td>
            <td>Có (dữ liệu + metadata)</td>
            <td>Commit transaction, file cấu hình quan trọng</td>
          </tr>
          <tr>
            <td>
              <code>fdatasync()</code>
            </td>
            <td>Có, bỏ qua metadata không cần thiết (mtime)</td>
            <td>WAL ghi đè vùng đã cấp sẵn: nhanh hơn fsync</td>
          </tr>
          <tr>
            <td>
              <code>O_SYNC</code> / <code>O_DSYNC</code>
            </td>
            <td>Có, mỗi write() tự chờ đĩa</td>
            <td>Ghi ít nhưng lần nào cũng phải bền</td>
          </tr>
          <tr>
            <td>
              <code>O_DIRECT</code>
            </td>
            <td>Không tự bền (vẫn cần fsync cho metadata và cache của ổ)</td>
            <td>Database tự quản lý cache (InnoDB, Oracle), bỏ qua page cache để không cache hai lần</td>
          </tr>
        </tbody>
      </table>
      <p>
        Page cache cũng phục vụ <b>đọc</b>: cột <code>buff/cache</code> trong <code>free -h</code> là RAM đang làm cache, kernel trả lại khi
        app cần. PostgreSQL dựa nhiều vào page cache (nên <code>shared_buffers</code> chỉ đặt ~25% RAM), còn InnoDB dùng{' '}
        <code>O_DIRECT</code> và buffer pool lớn của riêng nó. Đọc file lần đầu chậm (cache lạnh), lần sau nhanh: benchmark nhớ tính tới
        điều này.
      </p>

      <h2>Liên hệ backend</h2>
      <p>
        Database xây độ bền (chữ D trong ACID) trên đúng cơ chế này: ghi log (WAL) rồi <code>fsync</code> trước khi báo COMMIT thành công (bài{' '}
        <a href="#/lesson/wal-recovery">WAL & recovery</a>). Các tuỳ chọn như <code>synchronous_commit = off</code> (PostgreSQL),{' '}
        <code>innodb_flush_log_at_trx_commit = 2</code> (MySQL) hay <code>appendfsync everysec</code> (Redis AOF) chính là đổi một khoảng có thể
        mất dữ liệu lấy tốc độ. Kafka mặc định dựa vào page cache và nhân bản sang nhiều máy thay vì fsync từng message.
      </p>
      <pre>
        <code>{`# Xem fd của một tiến trình trỏ tới đâu
ls -l /proc/<pid>/fd
lsof -p <pid>

# Xem inode của file, và tên trong thư mục trỏ tới inode nào
stat /data/orders.log
ls -i /data

# Bao nhiêu dữ liệu đang dirty chờ ghi xuống đĩa
grep -E 'Dirty|Writeback' /proc/meminfo

# Xem service có gọi fsync không, mất bao lâu
strace -f -T -e trace=write,fsync,fdatasync -p <pid>

# RAM đang làm page cache, và ngưỡng dirty hiện tại
free -h
sysctl vm.dirty_ratio vm.dirty_background_ratio vm.dirty_expire_centisecs

# Đĩa có đang là nút cổ chai không (cột wa, %util, await)
vmstat 1
iostat -x 1

# Đo độ trễ fsync của đĩa (giống cách etcd/Postgres ghi WAL)
fio --name=wal --rw=write --bs=4k --size=64m --fdatasync=1

# File đã xoá nhưng còn bị giữ fd (đĩa đầy mà du không thấy)
lsof +L1`}</code>
      </pre>
      <p>
        Sự cố hay gặp: log xoay vòng xoá file nhưng tiến trình vẫn giữ fd, nên <code>df</code> báo đầy còn <code>du</code> không thấy. Ngoài
        ra hết <b>inode</b> (<code>df -i</code>) cũng làm ghi file lỗi dù còn dung lượng, thường do hàng triệu file nhỏ. Mỗi tiến trình còn bị
        giới hạn số fd (<code>ulimit -n</code>, mặc định 1024): server nhiều kết nối gặp lỗi <code>EMFILE: too many open files</code> nếu
        không nâng giới hạn này.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'file-system',
  section: 'os',
  order: 207,
  level: 'Fresher',
  title: 'File system: fd, inode & page cache',
  short: 'File system',
  summary:
    'Gọi write() xong không có nghĩa dữ liệu đã nằm trên đĩa. Theo dữ liệu đi qua fd, inode, page cache rồi xuống đĩa.',
  code: [
    { name: 'app.c', lang: 'c', source: APP_C, caption: 'Service ghi đơn hàng vào file log' },
    { name: 'kernel.txt', lang: 'text', source: KERNEL_TXT, caption: 'Kernel làm gì ở mỗi system call' },
  ],
  inputs: [
    { key: 'fsync', label: 'Gọi fsync() trước khi trả lời khách', type: 'toggle' },
    {
      key: 'crash',
      label: 'Mất điện',
      type: 'select',
      options: [
        { value: 'end', label: 'Sau khi đã trả lời khách' },
        { value: 'write', label: 'Ngay sau write(), trước fsync()' },
        { value: 'none', label: 'Không mất điện' },
      ],
    },
  ],
  defaults: { fsync: true, crash: 'end' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Tiến trình / fd' },
    { tone: 'kernel', label: 'Open file table' },
    { tone: 'dns', label: 'Inode' },
    { tone: 'danger', label: 'Trang DIRTY (chưa xuống đĩa)' },
    { tone: 'hw', label: 'Ổ đĩa' },
  ],
};

export default lesson;
