import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Phase = 'ss' | 'ca' | 'dup' | 'timeout' | 'idle';

interface Rtt {
  n: number;
  cwnd: number;
  w: number;
  ssth: number;
  phase: Phase;
  loss?: 'dup' | 'timeout';
}

interface S {
  /** RTT hiện tại (-1 = chưa bắt đầu). */
  cur: number;
  hist: Rtt[];
  cwnd: number;
  ssth: number;
  rwnd: number;
  sent: number;
  recvFill: number;
  focus: 'none' | 'flow' | 'cong';
  yMax: number;
}

const N = 22;

/* TCP Reno viết lại bằng 5 ngôn ngữ (mô phỏng thuật toán của kernel, đơn vị: segment). */
const RENO: CodeFile['variants'] = {
  go: {
    file: 'reno.go',
    source: `// reno.go: TCP Reno, tính theo đơn vị segment (MSS)
type Reno struct{ cwnd, ssthresh, inFlight, rwnd float64 }

func NewReno() *Reno { return &Reno{cwnd: 1, ssthresh: SsthreshInit} } «init»

func (r *Reno) CanSend() bool { «cansend»
	return r.inFlight < min(r.cwnd, r.rwnd) // flow control + congestion control «cansend»
}

func (r *Reno) OnNewAck() {
	if r.cwnd < r.ssthresh { «ss»
		r.cwnd += 1 // slow start: +1 mỗi ACK → x2 mỗi RTT «ss»
	} else { «ca»
		r.cwnd += 1 / r.cwnd // congestion avoidance: +1 mỗi RTT «ca»
	}
}

func (r *Reno) On3DupAcks() { // mất 1 gói, các gói khác vẫn tới «dup»
	r.ssthresh = max(math.Floor(r.inFlight/2), 2) «dup»
	r.cwnd = r.ssthresh // fast recovery: giảm một nửa «dup»
	r.retransmitLost() «dup»
}

func (r *Reno) OnTimeout() { // im lặng hoàn toàn: nghẽn nặng «timeout»
	r.ssthresh = max(math.Floor(r.inFlight/2), 2) «timeout»
	r.cwnd = 1 // về lại slow start «timeout»
	r.retransmitLost() «timeout»
}
`,
  },
  node: {
    file: 'reno.ts',
    source: `// reno.ts: TCP Reno, tính theo đơn vị segment (MSS)
class Reno {
  cwnd = 1; ssthresh = SSTHRESH_INIT; «init»
  inFlight = 0; rwnd = 0;

  canSend(): boolean { «cansend»
    return this.inFlight < Math.min(this.cwnd, this.rwnd); // flow control + congestion control «cansend»
  }

  onNewAck() {
    if (this.cwnd < this.ssthresh) { «ss»
      this.cwnd += 1; // slow start: +1 mỗi ACK → x2 mỗi RTT «ss»
    } else { «ca»
      this.cwnd += 1 / this.cwnd; // congestion avoidance: +1 mỗi RTT «ca»
    }
  }

  on3DupAcks() { // mất 1 gói, các gói khác vẫn tới «dup»
    this.ssthresh = Math.max(Math.floor(this.inFlight / 2), 2); «dup»
    this.cwnd = this.ssthresh; // fast recovery: giảm một nửa «dup»
    this.retransmitLost(); «dup»
  }

  onTimeout() { // im lặng hoàn toàn: nghẽn nặng «timeout»
    this.ssthresh = Math.max(Math.floor(this.inFlight / 2), 2); «timeout»
    this.cwnd = 1; // về lại slow start «timeout»
    this.retransmitLost(); «timeout»
  }
}
`,
  },
  java: {
    file: 'Reno.java',
    source: `// Reno.java: TCP Reno, tính theo đơn vị segment (MSS)
class Reno {
  double cwnd = 1, ssthresh = SSTHRESH_INIT; «init»
  double inFlight, rwnd;

  boolean canSend() { «cansend»
    return inFlight < Math.min(cwnd, rwnd); // flow control + congestion control «cansend»
  }

  void onNewAck() {
    if (cwnd < ssthresh) { «ss»
      cwnd += 1; // slow start: +1 mỗi ACK → x2 mỗi RTT «ss»
    } else { «ca»
      cwnd += 1 / cwnd; // congestion avoidance: +1 mỗi RTT «ca»
    }
  }

  void on3DupAcks() { // mất 1 gói, các gói khác vẫn tới «dup»
    ssthresh = Math.max(Math.floor(inFlight / 2), 2); «dup»
    cwnd = ssthresh; // fast recovery: giảm một nửa «dup»
    retransmitLost(); «dup»
  }

  void onTimeout() { // im lặng hoàn toàn: nghẽn nặng «timeout»
    ssthresh = Math.max(Math.floor(inFlight / 2), 2); «timeout»
    cwnd = 1; // về lại slow start «timeout»
    retransmitLost(); «timeout»
  }
}
`,
  },
  csharp: {
    file: 'Reno.cs',
    source: `// Reno.cs: TCP Reno, tính theo đơn vị segment (MSS)
class Reno
{
    double cwnd = 1, ssthresh = SsthreshInit; «init»
    double inFlight, rwnd;

    public bool CanSend() => «cansend»
        inFlight < Math.Min(cwnd, rwnd); // flow control + congestion control «cansend»

    public void OnNewAck()
    {
        if (cwnd < ssthresh) «ss»
            cwnd += 1; // slow start: +1 mỗi ACK → x2 mỗi RTT «ss»
        else «ca»
            cwnd += 1 / cwnd; // congestion avoidance: +1 mỗi RTT «ca»
    }

    public void On3DupAcks() // mất 1 gói, các gói khác vẫn tới «dup»
    {
        ssthresh = Math.Max(Math.Floor(inFlight / 2), 2); «dup»
        cwnd = ssthresh; // fast recovery: giảm một nửa «dup»
        RetransmitLost(); «dup»
    }

    public void OnTimeout() // im lặng hoàn toàn: nghẽn nặng «timeout»
    {
        ssthresh = Math.Max(Math.Floor(inFlight / 2), 2); «timeout»
        cwnd = 1; // về lại slow start «timeout»
        RetransmitLost(); «timeout»
    }
}
`,
  },
  rust: {
    file: 'reno.rs',
    source: `// reno.rs: TCP Reno, tính theo đơn vị segment (MSS)
struct Reno { cwnd: f64, ssthresh: f64, in_flight: f64, rwnd: f64 }

impl Reno {
    fn new(rwnd: f64) -> Self { Reno { cwnd: 1.0, ssthresh: SSTHRESH_INIT, in_flight: 0.0, rwnd } } «init»

    fn can_send(&self) -> bool { «cansend»
        self.in_flight < self.cwnd.min(self.rwnd) // flow control + congestion control «cansend»
    }

    fn on_new_ack(&mut self) {
        if self.cwnd < self.ssthresh { «ss»
            self.cwnd += 1.0; // slow start: +1 mỗi ACK → x2 mỗi RTT «ss»
        } else { «ca»
            self.cwnd += 1.0 / self.cwnd; // congestion avoidance: +1 mỗi RTT «ca»
        }
    }

    fn on_3_dup_acks(&mut self) { // mất 1 gói, các gói khác vẫn tới «dup»
        self.ssthresh = (self.in_flight / 2.0).floor().max(2.0); «dup»
        self.cwnd = self.ssthresh; // fast recovery: giảm một nửa «dup»
        self.retransmit_lost(); «dup»
    }

    fn on_timeout(&mut self) { // im lặng hoàn toàn: nghẽn nặng «timeout»
        self.ssthresh = (self.in_flight / 2.0).floor().max(2.0); «timeout»
        self.cwnd = 1.0; // về lại slow start «timeout»
        self.retransmit_lost(); «timeout»
    }
}
`,
  },
};

const RWND = `# Bên nhận quảng cáo rwnd trong MỌI segment (trường window, 16 bit)
rwnd = recv_buffer_size - bytes_app_chưa_đọc

# App đọc chậm → buffer đầy dần → rwnd giảm → bên gửi phải chậm lại
# rwnd = 0 → bên gửi dừng hẳn, định kỳ gửi "zero window probe"

$ ss -ti dst 203.0.113.10
  cubic wscale:7,7 rto:204 rtt:3.1/1.2 mss:1448 cwnd:10 ssthresh:7
  rcv_space:14480 snd_wnd:65536 ...
`;

function simulate(ssth0: number, rwnd: number, losses: Set<number>, kind: 'dup' | 'timeout') {
  const out: Rtt[] = [];
  let cwnd = 1;
  let ssth = ssth0;
  let idleNext = false;
  for (let n = 0; n < N; n++) {
    if (idleNext) {
      out.push({ n, cwnd: 0, w: 0, ssth, phase: 'idle' });
      idleNext = false;
      cwnd = 1;
      continue;
    }
    const w = Math.min(cwnd, rwnd);
    const phase: Phase = cwnd < ssth ? 'ss' : 'ca';
    if (losses.has(n)) {
      const nssth = Math.max(Math.floor(w / 2), 2);
      out.push({ n, cwnd, w, ssth, phase: kind, loss: kind });
      ssth = nssth;
      if (kind === 'dup') cwnd = ssth;
      else {
        idleNext = true;
        cwnd = 1;
      }
    } else {
      out.push({ n, cwnd, w, ssth, phase });
      if (cwnd < ssth) cwnd = Math.min(cwnd * 2, ssth);
      else cwnd += 1;
      cwnd = Math.min(cwnd, rwnd);
    }
  }
  return out;
}

function build(inputs: InputValues) {
  const ssth0 = Number(inputs.ssthresh ?? 16);
  const rwnd = Number(inputs.rwnd ?? 20);
  const lossAt = Number(inputs.lossAt ?? 10);
  const kind = String(inputs.kind ?? 'dup') === 'timeout' ? 'timeout' : 'dup';
  const repeat = Boolean(inputs.repeat ?? true);
  const losses = new Set<number>();
  if (lossAt > 0) for (let n = lossAt; n < N; n += repeat ? 6 : 1000) losses.add(n);
  const sim = simulate(ssth0, rwnd, losses, kind);
  const rawMax = Math.max(rwnd, ssth0, ...sim.map((x) => x.cwnd)) + 2;
  const yTick = rawMax <= 24 ? 4 : 8;
  const yMax = Math.ceil(rawMax / yTick) * yTick;

  const r = recorder<S>({
    cur: -1,
    hist: [],
    cwnd: 1,
    ssth: ssth0,
    rwnd,
    sent: 0,
    recvFill: 0,
    focus: 'none',
    yMax,
  });

  r.step({
    title: 'Hai cái van: rwnd và cwnd',
    note: (
      <>
        <p>
          TCP không gửi hết dữ liệu một lúc. Tại mỗi thời điểm, số byte "đang bay" (đã gửi, chưa được ACK) không được vượt quá{' '}
          <b>min(rwnd, cwnd)</b>:
        </p>
        <ul>
          <li>
            <b>rwnd</b> (receive window): bên nhận còn chỗ bao nhiêu. Bảo vệ <b>bên nhận</b>. Đây là <b>flow control</b>.
          </li>
          <li>
            <b>cwnd</b> (congestion window): bên gửi <i>đoán</i> mạng chịu được bao nhiêu. Bảo vệ <b>mạng</b>. Đây là <b>congestion control</b>.
          </li>
        </ul>
        <p className="muted">Bài này tính theo đơn vị segment (MSS) và theo từng RTT cho dễ nhìn.</p>
      </>
    ),
    code: 'reno:@cansend',
  });

  r.step(
    {
      title: `Flow control: bên nhận quảng cáo rwnd = ${rwnd}`,
      note: (
        <>
          <p>
            Mỗi ACK mang trường <b>window</b>: số byte còn trống trong recv buffer. Nếu app bên nhận đọc chậm, buffer đầy dần, rwnd nhỏ lại,
            và bên gửi tự động chậm theo. Ví dụ trong hình: app chưa đọc {rwnd - 6} segment nên rwnd chỉ còn 6.
          </p>
          <p>
            Nếu rwnd = 0, bên gửi <b>dừng hẳn</b> và thỉnh thoảng gửi "zero window probe" để hỏi lại. Trong phần mô phỏng phía sau, giả sử app
            đọc kịp nên rwnd luôn bằng {rwnd} segment. (Bài <a href="#/lesson/socket-buffer">Socket buffer</a>,{' '}
            <a href="#/lesson/backpressure">Backpressure</a>.)
          </p>
        </>
      ),
      code: 'rwnd.txt:2-5',
      log: log.net(`ACK window = ${rwnd} MSS`),
    },
    (s) => {
      s.focus = 'flow';
      s.recvFill = rwnd - 6;
    },
  );

  r.step(
    {
      title: `Congestion control: bắt đầu nhỏ, ssthresh = ${ssth0}`,
      note: (
        <>
          <p>
            Mạng không báo cho ai biết nó còn chịu được bao nhiêu. Bên gửi chỉ có một tín hiệu: <b>mất gói</b> (router quá tải thì vứt gói). Nên
            TCP dò dần: bắt đầu với cwnd nhỏ, tăng lên tới khi mất gói, rồi lùi lại.
          </p>
          <p>
            <b>ssthresh</b> (slow start threshold) là ngưỡng chuyển từ "tăng nhanh" sang "tăng chậm". Ban đầu đặt là {ssth0}. Ở đây cwnd bắt đầu từ
            1 cho dễ nhìn; Linux thực tế bắt đầu từ 10 segment.
          </p>
        </>
      ),
      code: 'reno:@init',
    },
    (s) => {
      s.focus = 'cong';
      s.recvFill = 0;
    },
  );

  let seenCA = false;
  let seenCap = false;
  let sent = 0;
  sim.forEach((x, i) => {
    const next = sim[i + 1];
    const nextC = next ? (next.phase === 'idle' ? 1 : next.cwnd) : x.cwnd;
    sent += x.loss ? x.w - 1 : x.w;
    let title: string;
    let note: ReactNode;
    let code = 'reno:@ss';
    const logs = [];
    const capped = x.cwnd >= rwnd && x.phase !== 'idle';
    if (x.phase === 'idle') {
      title = `RTT ${x.n}: im lặng chờ RTO`;
      note = (
        <p>
          Không đủ ACK lặp để fast retransmit, nên bên gửi phải ngồi chờ bộ hẹn giờ RTO (ít nhất 200 ms, thường lớn hơn nhiều RTT).{' '}
          <b>Không gửi được gì</b> cả RTT này: đường truyền bỏ trống. Hết giờ, nó gửi lại segment mất với cwnd = 1.
        </p>
      );
      code = 'reno:@timeout';
      logs.push(log.warn('RTO timer…'));
    } else if (x.loss === 'dup') {
      title = `RTT ${x.n}: mất 1 gói, 3 ACK lặp → giảm một nửa`;
      note = (
        <>
          <p>
            Cửa sổ {x.w} segment, một segment bị router vứt. Các segment sau vẫn tới nên bên nhận gửi ACK lặp. Đủ <b>3 ACK lặp</b>: bên gửi gửi
            lại ngay (fast retransmit) và kết luận "mạng hơi đầy".
          </p>
          <p>
            Phản ứng của Reno: <b>ssthresh = {x.w} / 2 = {Math.max(Math.floor(x.w / 2), 2)}</b>, <b>cwnd = ssthresh</b> (fast recovery). Giảm
            theo cấp số nhân (Multiplicative Decrease), rồi tiếp tục tăng chậm, không quay về 1.
          </p>
          <p className="muted">CUBIC (mặc định trên Linux) giảm nhẹ hơn: cwnd còn 70% thay vì 50%.</p>
        </>
      );
      code = 'reno:@dup';
      logs.push(log.warn(`3 dup ACK: ssthresh=${Math.max(Math.floor(x.w / 2), 2)}, cwnd=${nextC}`));
    } else if (x.loss === 'timeout') {
      title = `RTT ${x.n}: mất gói, không có đủ ACK lặp`;
      note = (
        <>
          <p>
            Cửa sổ {x.w} segment, một segment mất và (giả sử) các segment sau cũng không sinh đủ 3 ACK lặp: ví dụ mất nhiều gói liền, hay mất ở
            cuối dòng dữ liệu. Bên gửi không biết gì cho tới khi <b>hết RTO</b>.
          </p>
          <p>
            Timeout là tín hiệu nghẽn <b>nặng</b>, nên phản ứng mạnh: <b>ssthresh = {x.w} / 2 = {Math.max(Math.floor(x.w / 2), 2)}</b>,{' '}
            <b>cwnd = 1</b>, làm lại slow start từ đầu.
          </p>
        </>
      );
      code = 'reno:@timeout';
      logs.push(log.warn(`timeout: ssthresh=${Math.max(Math.floor(x.w / 2), 2)}, cwnd=1`));
    } else if (x.phase === 'ss' && !capped) {
      title = `RTT ${x.n}: slow start, cwnd ${x.cwnd} → ${nextC}`;
      note =
        x.n === 0 ? (
          <p>
            cwnd = 1: gửi 1 segment, chờ ACK. <b>Slow start</b>: mỗi ACK nhận về làm cwnd <b>+1</b>. Gửi bao nhiêu segment thì về bấy nhiêu ACK,
            nên sau mỗi RTT cwnd <b>gấp đôi</b>. Tên "slow" là vì bắt đầu từ thấp, chứ thực ra tăng rất nhanh (theo hàm mũ).
          </p>
        ) : nextC === x.ssth && x.cwnd * 2 > x.ssth ? (
          <p>
            Gửi {x.w} segment, nhận {x.w} ACK. Gấp đôi sẽ là {x.cwnd * 2}, vượt ssthresh = {x.ssth}, nên cwnd dừng ở {x.ssth} và từ RTT sau chuyển
            sang <b>congestion avoidance</b>.
          </p>
        ) : nextC === x.ssth ? (
          <p>
            Gửi {x.w} segment, nhận {x.w} ACK: cwnd {x.cwnd} → {nextC}, chạm <b>ssthresh</b>. Từ RTT sau chuyển sang <b>congestion avoidance</b>.
          </p>
        ) : (
          <p>
            Gửi {x.w} segment, nhận {x.w} ACK, cwnd {x.cwnd} → {nextC}. Vẫn dưới ssthresh = {x.ssth} nên tiếp tục gấp đôi.
          </p>
        );
      logs.push(log.os(`cwnd=${x.cwnd} (slow start)`));
    } else {
      code = 'reno:@ca';
      title = capped ? `RTT ${x.n}: bị rwnd giới hạn ở ${rwnd}` : `RTT ${x.n}: congestion avoidance, cwnd ${x.cwnd} → ${nextC}`;
      if (capped && !seenCap) {
        note = (
          <p>
            cwnd đã chạm <b>rwnd = {rwnd}</b>. Lúc này giới hạn là <b>bên nhận</b>, không phải mạng: dù mạng còn chỗ, bên gửi cũng không được gửi
            quá {rwnd} segment mỗi RTT. Tăng cwnd thêm cũng vô ích (Linux ngừng tăng khi không dùng hết cwnd). Muốn nhanh hơn thì bên nhận cần
            buffer lớn hơn.
          </p>
        );
        code = 'reno:@cansend';
        seenCap = true;
      } else if (capped) {
        note = <p>Vẫn bị rwnd = {rwnd} chặn trên. Mỗi RTT gửi đúng {rwnd} segment.</p>;
        code = 'reno:@cansend';
      } else if (!seenCA) {
        note = (
          <p>
            cwnd ≥ ssthresh: <b>congestion avoidance</b>. Mỗi ACK chỉ tăng cwnd thêm 1/cwnd, tức <b>+1 mỗi RTT</b>. Đây là phần{' '}
            <b>Additive Increase</b> của AIMD: đã gần ngưỡng từng gây nghẽn thì dò từng bước một.
          </p>
        );
        seenCA = true;
      } else {
        note = (
          <p>
            Gửi {x.w} segment, không mất gói: cwnd {x.cwnd} → {nextC} (+1).
          </p>
        );
      }
      logs.push(log.os(`cwnd=${x.cwnd} (${capped ? 'giới hạn bởi rwnd' : 'congestion avoidance'})`));
    }
    const snapSent = sent;
    r.step({ title, note, code, log: logs }, (s) => {
      s.focus = 'none';
      s.cur = x.n;
      s.hist.push(x);
      s.cwnd = x.cwnd;
      s.ssth = x.ssth;
      s.sent = snapSent;
    });
  });

  const lossCount = sim.filter((x) => x.loss).length;
  r.step(
    {
      title: `Tổng kết: ${sent} segment trong ${N} RTT`,
      note: (
        <>
          <p>
            Trung bình {(sent / N).toFixed(1)} segment mỗi RTT.{' '}
            {lossCount === 0
              ? 'Không mất gói nên cwnd chỉ dừng lại khi chạm rwnd: flow control là giới hạn duy nhất.'
              : kind === 'dup'
                ? 'Mỗi lần mất gói, cwnd giảm một nửa rồi lại tăng dần: hình răng cưa đặc trưng của AIMD.'
                : 'Mỗi lần timeout, cwnd về 1 và mất thêm một RTT im lặng: timeout đắt hơn 3 ACK lặp rất nhiều.'}
          </p>
          <p>
            Thử đổi Inputs: đổi kiểu mất gói giữa <b>3 ACK lặp</b> và <b>timeout</b>, đặt ssthresh ban đầu thấp (4) hoặc cao (32), thu nhỏ rwnd để
            thấy flow control chặn trên, hoặc đặt "mất gói ở RTT" = 0 để mạng không bao giờ mất gói.
          </p>
        </>
      ),
      code: 'reno:@cansend',
      log: log.ok(`tổng ${sent} segment, ${lossCount} lần mất gói`),
    },
    (s) => {
      s.cur = N;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CX0 = 80;
const CX1 = 920;
const CY0 = 250;
const CY1 = 492;

const PHASE_NAME: Record<Phase, string> = {
  ss: 'slow start',
  ca: 'congestion avoidance',
  dup: 'fast retransmit',
  timeout: 'mất gói → timeout',
  idle: 'chờ RTO',
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const kind = String(inputs.kind ?? 'dup');
  const last = s.hist[s.hist.length - 1];
  const xOf = (n: number) => CX0 + (n * (CX1 - CX0)) / (N - 1);
  const yOf = (v: number) => CY1 - (v / s.yMax) * (CY1 - CY0);
  const tick = s.yMax <= 24 ? 4 : 8;

  // Cửa sổ đang bay
  const w = last && s.cur < N ? last.w : 0;
  const lostIdx = last?.loss ? Math.floor(w / 3) : -1;
  const sq = 17;
  const gap = 3;
  const px0 = 190;

  const pts = s.hist.map((x) => `${xOf(x.n)},${yOf(x.cwnd)}`);
  let ssPath = '';
  s.hist.forEach((x, i) => {
    const xa = xOf(x.n) - (i === 0 ? 0 : (CX1 - CX0) / (N - 1) / 2);
    const xb = xOf(x.n) + (CX1 - CX0) / (N - 1) / 2;
    ssPath += `${i === 0 ? 'M' : 'L'}${xa},${yOf(x.ssth)} L${Math.min(xb, CX1)},${yOf(x.ssth)} `;
  });

  return (
    <Stage label="Cửa sổ TCP theo thời gian">
      {/* Bên gửi */}
      <Box x={20} y={40} w={150} h={156} title="Bên gửi" sub="TCP Reno" tone="kernel" active={s.focus === 'cong'} />
      <Label x={32} y={104} size={14}>
        cwnd =
      </Label>
      <Label x={158} y={104} size={20} weight={700} anchor="end" mono tone="net">
        {s.cur >= 0 && s.cur < N ? (last?.phase === 'idle' ? '…' : s.cwnd) : s.cur < 0 ? 1 : '-'}
      </Label>
      <Label x={32} y={134} size={14}>
        ssthresh =
      </Label>
      <Label x={158} y={134} size={20} weight={700} anchor="end" mono tone="kernel">
        {s.cur < N ? s.ssth : '-'}
      </Label>
      <Label x={32} y={176} size={13} tone="muted">
        {last && s.cur < N ? PHASE_NAME[last.phase] : s.cur < 0 ? 'chưa gửi' : 'xong'}
      </Label>

      {/* Đường truyền: các segment đang bay trong RTT này */}
      <Label x={px0} y={62} size={15}>
        {s.cur < 0
          ? s.focus === 'flow'
            ? 'Bên gửi chỉ được gửi tối đa min(cwnd, rwnd) segment chưa ACK'
            : 'Mỗi RTT, bên gửi phát đi một "cửa sổ" segment'
          : s.cur >= N
            ? `Đã gửi tổng cộng ${s.sent} segment`
            : last.phase === 'idle'
              ? `RTT ${s.cur}: không gửi gì, chờ bộ hẹn giờ…`
              : `RTT ${s.cur}: gửi ${w} segment = min(cwnd ${last.cwnd}, rwnd ${s.rwnd})`}
      </Label>
      <rect x={px0 - 6} y={74} width={20 * (sq + gap) + 8} height={2 * (sq + gap) + 10} rx={6} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
      {Array.from({ length: w }).map((_, i) => {
        const lost = i === lostIdx;
        const x = px0 + (i % 20) * (sq + gap);
        const y = 80 + Math.floor(i / 20) * (sq + gap);
        return (
          <g key={`${s.cur}-${i}`} className={`tone-${lost ? 'danger' : 'net'}`}>
            <rect x={x} y={y} width={sq} height={sq} rx={3} style={{ fill: lost ? 'var(--tone-bg)' : 'var(--tone)', stroke: 'var(--tone)', opacity: lost ? 1 : 0.8 }} />
            {lost && (
              <text x={x + sq / 2} y={y + 13} textAnchor="middle" fontSize={13} fontWeight={700} style={{ fill: 'var(--c-danger)' }}>
                ✕
              </text>
            )}
          </g>
        );
      })}
      {last?.loss && s.cur < N && (
        <Label x={px0} y={142} size={13} tone="danger">
          {last.loss === 'dup' ? '1 segment mất → 3 ACK lặp → gửi lại ngay' : '1 segment mất → không đủ ACK lặp → chờ RTO'}
        </Label>
      )}
      <Label x={px0} y={168} size={13} tone="muted">
        {`cửa sổ hiệu dụng = min(cwnd, rwnd) · đã gửi: ${s.sent} segment`}
      </Label>

      {/* Bên nhận */}
      <Box x={610} y={40} w={150} h={156} title="Bên nhận" sub={`rwnd = ${s.rwnd - s.recvFill}`} tone="app" active={s.focus === 'flow'} />
      <Label x={622} y={98} size={13} tone="muted">
        recv buffer ({s.rwnd} MSS)
      </Label>
      <rect x={622} y={106} width={126} height={22} rx={4} style={{ fill: 'none', stroke: 'var(--c-app)', strokeWidth: 1.5 }} />
      <rect
        x={622}
        y={106}
        width={(126 * s.recvFill) / s.rwnd}
        height={22}
        rx={4}
        className="tone-app"
        style={{ fill: 'var(--tone)', opacity: 0.6, transition: 'width var(--dur)' }}
      />
      <Label x={622} y={148} size={13} tone="muted">
        {s.recvFill ? 'tô màu: app chưa đọc' : 'app đọc kịp: buffer trống'}
      </Label>
      <Label x={622} y={168} size={13} tone="muted">
        {`trống = rwnd = ${s.rwnd - s.recvFill}`}
      </Label>

      {/* Biến */}
      <Html x={775} y={40} w={165} h={156}>
        <div className="minitable tone-muted" style={{ padding: '6px 10px', lineHeight: 1.5 }}>
          <div style={{ fontSize: 15, marginBottom: 2 }}>Ai đang giới hạn?</div>
          {last && s.cur < N && last.phase !== 'idle' ? (
            <>
              <div>
                cwnd: <b className="mono">{last.cwnd}</b> · rwnd: <b className="mono">{s.rwnd}</b>
              </div>
              <div style={{ fontWeight: 700, color: last.cwnd >= s.rwnd ? 'var(--c-app)' : 'var(--c-net)' }}>
                {last.cwnd >= s.rwnd ? 'bên nhận (flow)' : 'mạng (congestion)'}
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>{PHASE_NAME[last.phase]}</div>
            </>
          ) : (
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>
              {s.cur < 0 ? 'min(cwnd, rwnd) quyết định tốc độ gửi' : s.cur >= N ? 'xem biểu đồ bên dưới' : 'đang chờ RTO'}
            </div>
          )}
        </div>
      </Html>

      {/* Biểu đồ */}
      <Label x={20} y={228} size={16} weight={700}>
        cwnd theo từng RTT
      </Label>
      <g transform="translate(470,222)">
        <line x1={0} x2={24} y1={0} y2={0} style={{ stroke: 'var(--c-net)', strokeWidth: 3 }} />
        <Label x={30} y={5} size={13}>
          cwnd
        </Label>
        <line x1={80} x2={104} y1={0} y2={0} style={{ stroke: 'var(--c-kernel)', strokeWidth: 2, strokeDasharray: '6 4' }} />
        <Label x={110} y={5} size={13}>
          ssthresh
        </Label>
        <line x1={180} x2={204} y1={0} y2={0} style={{ stroke: 'var(--c-app)', strokeWidth: 2, strokeDasharray: '2 4' }} />
        <Label x={210} y={5} size={13}>
          rwnd
        </Label>
        <Label x={260} y={5} size={13} tone="danger">
          ✕ mất gói
        </Label>
        <rect x={340} y={-8} width={14} height={14} className="tone-dns" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
        <Label x={360} y={5} size={13}>
          slow start
        </Label>
      </g>

      {/* nền slow start */}
      {s.hist
        .filter((x) => x.phase === 'ss')
        .map((x) => (
          <rect
            key={`bg${x.n}`}
            x={xOf(x.n) - (CX1 - CX0) / (N - 1) / 2}
            y={CY0}
            width={(CX1 - CX0) / (N - 1)}
            height={CY1 - CY0}
            className="tone-dns"
            style={{ fill: 'var(--tone-bg)', opacity: 0.7 }}
          />
        ))}
      {/* lưới */}
      {Array.from({ length: s.yMax / tick + 1 }).map((_, i) => (
        <g key={`gy${i}`}>
          <line x1={CX0} x2={CX1} y1={yOf(i * tick)} y2={yOf(i * tick)} style={{ stroke: 'var(--line)', strokeWidth: 1 }} />
          <text x={CX0 - 8} y={yOf(i * tick) + 4} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {i * tick}
          </text>
        </g>
      ))}
      {Array.from({ length: N }).map((_, n) =>
        n % 2 === 0 ? (
          <text key={`gx${n}`} x={xOf(n)} y={CY1 + 18} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {n}
          </text>
        ) : null,
      )}
      <Label x={CX1} y={CY1 + 36} anchor="end" size={13} tone="muted">
        RTT →
      </Label>
      <Label x={20} y={CY0 + 4} size={13} tone="muted">
        MSS
      </Label>

      {/* rwnd */}
      <line x1={CX0} x2={CX1} y1={yOf(s.rwnd)} y2={yOf(s.rwnd)} style={{ stroke: 'var(--c-app)', strokeWidth: 2, strokeDasharray: '2 4' }} />
      {/* ssthresh */}
      {ssPath && <path d={ssPath} style={{ fill: 'none', stroke: 'var(--c-kernel)', strokeWidth: 2, strokeDasharray: '6 4' }} />}
      {/* cwnd */}
      {pts.length > 1 && <polyline points={pts.join(' ')} style={{ fill: 'none', stroke: 'var(--c-net)', strokeWidth: 3 }} />}
      {s.hist.map((x) => {
        const isCur = x.n === s.cur;
        return (
          <g key={`p${x.n}`}>
            <circle cx={xOf(x.n)} cy={yOf(x.cwnd)} r={isCur ? 6 : 3.5} style={{ fill: x.loss ? 'var(--c-danger)' : 'var(--c-net)', stroke: 'var(--bg)', strokeWidth: 1.5 }} />
            {x.loss && (
              <text x={xOf(x.n)} y={yOf(x.cwnd) - 10} textAnchor="middle" fontSize={15} fontWeight={700} style={{ fill: 'var(--c-danger)' }}>
                ✕
              </text>
            )}
            {isCur && x.phase !== 'idle' && (
              <text
                x={xOf(x.n) + (x.n > N - 4 ? -10 : 10)}
                y={yOf(x.cwnd) + (x.loss ? 18 : -10)}
                textAnchor={x.n > N - 4 ? 'end' : 'start'}
                fontSize={12}
                className="mono"
                style={{ fill: 'var(--c-net)', fontWeight: 700 }}
              >
                {x.cwnd}
              </text>
            )}
          </g>
        );
      })}
      {s.cur >= 0 && s.cur < N && (
        <line x1={xOf(s.cur)} x2={xOf(s.cur)} y1={CY0} y2={CY1} style={{ stroke: 'var(--c-danger)', strokeWidth: 1, strokeDasharray: '3 4', opacity: 0.7 }} />
      )}
      {kind === 'timeout' &&
        s.hist
          .filter((x) => x.phase === 'idle')
          .map((x) => (
            <text key={`idle${x.n}`} x={xOf(x.n)} y={yOf(0) - 8} textAnchor="middle" fontSize={11} style={{ fill: 'var(--c-danger)' }}>
              RTO
            </text>
          ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Hai vấn đề khác nhau</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Flow control</th>
            <th>Congestion control</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Bảo vệ ai</td>
            <td>Bên nhận (buffer không tràn)</td>
            <td>Mạng (router không quá tải)</td>
          </tr>
          <tr>
            <td>Biến</td>
            <td>rwnd: bên nhận quảng cáo trong mỗi ACK</td>
            <td>cwnd: bên gửi tự ước lượng</td>
          </tr>
          <tr>
            <td>Thông tin từ đâu</td>
            <td>Chính xác: bên nhận nói thẳng</td>
            <td>Suy đoán: từ mất gói (hoặc độ trễ tăng, cờ ECN do router đánh dấu)</td>
          </tr>
          <tr>
            <td>Giới hạn</td>
            <td colSpan={2}>Bên gửi chỉ được có min(rwnd, cwnd) byte chưa ACK</td>
          </tr>
        </tbody>
      </table>

      <h2>TCP Reno từng bước</h2>
      <ul>
        <li>
          <b>Slow start</b> (cwnd &lt; ssthresh): +1 MSS mỗi ACK, tức gấp đôi mỗi RTT. Nhanh chóng tìm vùng gần đúng.
        </li>
        <li>
          <b>Congestion avoidance</b> (cwnd ≥ ssthresh): +1 MSS mỗi RTT. Dò cẩn thận gần ngưỡng.
        </li>
        <li>
          <b>3 ACK lặp</b>: mất một gói nhưng mạng vẫn chạy. ssthresh = cwnd/2, cwnd = ssthresh (fast recovery). Đây là "MD" của AIMD.
        </li>
        <li>
          <b>Timeout</b>: không có tín hiệu gì, coi như nghẽn nặng. ssthresh = cwnd/2, cwnd = 1, slow start lại.
        </li>
      </ul>
      <p>
        <b>AIMD</b> (Additive Increase, Multiplicative Decrease) tạo ra hình răng cưa. Nó có một tính chất đẹp: nhiều kết nối cùng đi qua một
        nút cổ chai sẽ dần chia đều băng thông cho nhau, vì kết nối lớn bị cắt nhiều hơn khi cùng giảm một nửa.
      </p>

      <h2>Vì sao chuyện này ảnh hưởng tới backend</h2>
      <ul>
        <li>
          <b>Kết nối mới thì chậm.</b> Mỗi kết nối bắt đầu bằng slow start. Một response 1 MB qua kết nối mới cần vài RTT chỉ để "lấy đà". Đây là
          lý do keep-alive, connection pool và HTTP/2 (một kết nối dùng lâu) quan trọng.
        </li>
        <li>
          <b>Băng thông tối đa ≈ cửa sổ / RTT.</b> Với rwnd 64 KB và RTT 100 ms, tối đa chỉ ~5 Mbit/s dù đường truyền 1 Gbit/s. Cần window
          scaling và buffer đủ lớn cho đường xa (bandwidth-delay product).
        </li>
        <li>
          <b>Mất gói làm tụt tốc độ mạnh</b>, không chỉ thêm một lần gửi lại. 1% mất gói có thể giảm throughput nhiều lần.
        </li>
        <li>
          <b>Linux dùng CUBIC</b> mặc định: khi mất gói chỉ giảm cwnd còn <b>70%</b> (không phải 50% như Reno), rồi tăng theo hàm bậc ba của
          thời gian kể từ lần mất gói cuối, nên phục hồi nhanh hơn Reno trên đường băng thông lớn, RTT dài. Google dùng <b>BBR</b> (đo băng
          thông và RTT thay vì chờ mất gói). Ý tưởng cwnd và ssthresh vẫn giữ nguyên.
        </li>
      </ul>

      <h2>Góc senior: những con số nên nhớ</h2>
      <ul>
        <li>
          <b>Bandwidth-delay product (BDP)</b> = băng thông × RTT là số byte phải "đang bay" để lấp đầy đường truyền. 100 Mbit/s × 100 ms ={' '}
          <b>1,25 MB</b>: cả rwnd (recv buffer bên nhận) lẫn send buffer bên gửi phải lớn cỡ đó. Linux tự điều chỉnh buffer trong khoảng{' '}
          <code>net.ipv4.tcp_rmem</code> / <code>tcp_wmem</code>; đặt <code>SO_RCVBUF</code> thủ công sẽ <b>tắt</b> autotuning cho socket đó.
        </li>
        <li>
          <b>Mất gói đắt cỡ nào</b> (công thức Mathis, cho Reno): throughput ≈ (MSS / RTT) × 1,22 / √p. MSS 1460 B, RTT 100 ms, p = 1% → chỉ
          khoảng <b>1,4 Mbit/s</b>, bất kể đường truyền nhanh tới đâu.
        </li>
        <li>
          <b>initcwnd = 10</b>: RTT đầu tiên gửi được khoảng 14 KB. Response đầu nhỏ hơn mức đó về trong 1 RTT; lớn hơn thì tốn thêm RTT
          (cộng với bắt tay TCP và TLS).
        </li>
        <li>
          <b>Slow start after idle</b>: mặc định <code>net.ipv4.tcp_slow_start_after_idle = 1</code>, kết nối keep-alive nghỉ lâu hơn RTO sẽ
          bị hạ cwnd về initcwnd. Với kết nối dài giữa các service trong datacenter, nhiều nơi đặt về 0.
        </li>
        <li>
          <b>Zero window</b>: app bên nhận không đọc kịp → rwnd = 0 → bên gửi dừng, <code>write()</code> bắt đầu chặn hoặc trả{' '}
          <code>EAGAIN</code>. Đây là cách backpressure lan ngược từ consumer chậm về producer.
        </li>
        <li>
          <b>Bufferbloat</b>: router có hàng đợi quá lớn khiến loss-based CC (Reno, CUBIC) lấp đầy hàng đợi trước khi mất gói, RTT tăng vọt.
          BBR và ECN giảm vấn đề này.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Slow start nghĩa là chậm."</b> Nó tăng theo hàm mũ; "slow" chỉ là so với việc gửi hết ngay từ đầu.
        </li>
        <li>
          <b>"rwnd và cwnd là một."</b> rwnd do bên nhận quyết định, cwnd do bên gửi tự tính. Hai cái độc lập; cái nhỏ hơn thắng.
        </li>
        <li>
          <b>"UDP không bị nghẽn."</b> UDP không có congestion control, nên nó gây nghẽn cho người khác và tự mất gói khi mạng đầy. QUIC phải tự cài
          congestion control trên UDP.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# cwnd, ssthresh, rtt, retrans, rcv_space, snd_wnd của từng kết nối
ss -tin
# Recv-Q/Send-Q lớn kéo dài: app đọc chậm (flow) hay mạng chậm (congestion)?
ss -tn

# Tổng số segment gửi lại toàn máy
nstat -az TcpRetransSegs TcpExtTCPLossProbes

# Thuật toán đang dùng, có sẵn, và các tham số buffer
sysctl net.ipv4.tcp_congestion_control
sysctl net.ipv4.tcp_available_congestion_control
sysctl net.ipv4.tcp_rmem net.ipv4.tcp_wmem net.ipv4.tcp_slow_start_after_idle

# Xem trường window và cờ ECE/CWR trên dây
sudo tcpdump -ni any -c 20 'tcp port 443'

# Giả lập mất gói để thấy throughput tụt
sudo tc qdisc add dev eth0 root netem loss 1% delay 50ms
iperf3 -c <server> -t 20
sudo tc qdisc del dev eth0 root`}</code>
      </pre>
      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>rwnd và cwnd khác nhau thế nào?</b> rwnd do bên nhận quảng cáo (chỗ trống trong recv buffer), bảo vệ bên nhận. cwnd do bên gửi tự
          ước lượng từ tín hiệu mất gói/độ trễ, bảo vệ mạng. Bên gửi bị giới hạn bởi min(rwnd, cwnd).
        </li>
        <li>
          <b>Vì sao tải file qua kết nối mới chậm hơn qua kết nối đã dùng?</b> Kết nối mới phải bắt tay và đi qua slow start; kết nối cũ đã có
          cwnd lớn (trừ khi nghỉ quá lâu và bị slow start after idle).
        </li>
        <li>
          <b>Throughput giữa hai DC xa nhau thấp dù link 10 Gbit/s, kiểm tra gì?</b> RTT và BDP so với <code>tcp_rmem/tcp_wmem</code> max,
          window scaling, tỉ lệ gửi lại (<code>ss -ti</code>, <code>nstat</code>), thuật toán CC (thử BBR).
        </li>
        <li>
          <b>Vì sao timeout bị phạt nặng hơn 3 ACK lặp?</b> ACK lặp chứng tỏ các gói sau vẫn đi qua (nghẽn nhẹ); im lặng hoàn toàn gợi ý
          nghẽn nặng, nên TCP lùi về cwnd = 1.
        </li>
      </ul>
      <p>
        Xem lại: <a href="#/lesson/tcp-handshake">SEQ, ACK & gửi lại</a>, <a href="#/lesson/tcp-udp">TCP vs UDP</a>,{' '}
        <a href="#/lesson/socket-buffer">Socket buffer</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'congestion-control',
  section: 'net',
  order: 144,
  stage: 4,
  level: 'Middle',
  title: 'Flow control & congestion control',
  short: 'Flow & congestion control',
  summary:
    'Receive window bảo vệ bên nhận, congestion window bảo vệ mạng. Xem slow start, AIMD và phản ứng khi mất gói.',
  code: [
    { name: 'reno', lang: 'go', source: '', variants: RENO, caption: 'TCP Reno: cwnd thay đổi khi có ACK, ACK lặp, timeout' },
    { name: 'rwnd.txt', lang: 'text', source: RWND, caption: 'Flow control: rwnd do bên nhận quảng cáo' },
  ],
  inputs: [
    { key: 'lossAt', label: 'Mất gói ở RTT (0 = không mất)', type: 'range', min: 0, max: 20 },
    {
      key: 'kind',
      label: 'Kiểu phát hiện mất gói',
      type: 'select',
      options: [
        { value: 'dup', label: '3 ACK lặp (fast retransmit)' },
        { value: 'timeout', label: 'Timeout (hết RTO)' },
      ],
    },
    { key: 'repeat', label: 'Mất gói lặp lại mỗi 6 RTT', type: 'toggle', hint: 'Bật để thấy hình răng cưa AIMD' },
    { key: 'ssthresh', label: 'ssthresh ban đầu', type: 'range', min: 4, max: 32, step: 4 },
    { key: 'rwnd', label: 'rwnd của bên nhận (MSS)', type: 'range', min: 8, max: 40, step: 4 },
  ],
  defaults: { lossAt: 10, kind: 'dup', repeat: true, ssthresh: 16, rwnd: 20 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'cwnd / segment đang bay' },
    { tone: 'kernel', label: 'ssthresh' },
    { tone: 'app', label: 'rwnd (bên nhận)' },
    { tone: 'dns', label: 'Giai đoạn slow start' },
    { tone: 'danger', label: 'Mất gói' },
  ],
};

export default lesson;
