import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Role = 'follower' | 'candidate' | 'leader' | 'down';

interface Entry {
  term: number;
  cmd: string;
}

interface Node {
  id: string;
  role: Role;
  term: number;
  voted: string | null;
  log: Entry[];
  commit: number;
  kv: string;
  /** Thời gian còn lại trước khi hết election timeout (0–100). */
  timer: number;
  votes: number;
}

interface Msg {
  key: string;
  from: number;
  to: number;
  text: string;
  tone: Tone;
  drop?: boolean;
}

interface S {
  nodes: Node[];
  msgs: Msg[];
  part: number[][] | null;
  client: { text: string; tone: Tone } | null;
}

const IDS = ['S1', 'S2', 'S3', 'S4', 'S5'];
const CX = 250;
const CY = 285;
const RAD = 178;
const POS: [number, number][] = IDS.map((_, i) => {
  const a = ((-90 + i * 72) * Math.PI) / 180;
  return [Math.round(CX + RAD * Math.cos(a)), Math.round(CY + RAD * Math.sin(a))];
});
const NR = 46;

const RAFT: CodeFile['variants'] = {
  go: {
    file: 'raft.go',
    source: `// raft.go: lõi Raft rút gọn, node nào cũng chạy cùng code này
func (n *Node) onElectionTimeout() { // lâu không nghe leader «timeout»
	n.term++ «campaign»
	n.role = Candidate «campaign»
	n.votedFor, n.votes = n.id, 1 // tự bầu cho mình «campaign»
	n.broadcast(RequestVote{Term: n.term, From: n.id, LastIndex: n.lastIndex(), LastTerm: n.lastTerm()}) «campaign»
}

func (n *Node) onRequestVote(req RequestVote) VoteReply { «vote»
	if req.Term > n.term { «vote»
		n.becomeFollower(req.Term) «vote»
	} «vote»
	grant := req.Term == n.term && «vote»
		(n.votedFor == "" || n.votedFor == req.From) && «vote»
		n.logUpToDate(req.LastIndex, req.LastTerm) // không bầu cho log cũ hơn «vote»
	if grant { «vote»
		n.votedFor = req.From «vote»
		n.resetElectionTimer() «vote»
	} «vote»
	return VoteReply{Term: n.term, Grant: grant} «vote»
}

func (n *Node) onVoteReply(res VoteReply) { «tally»
	if res.Term == n.term && res.Grant { // bỏ qua phiếu của term cũ «tally»
		n.votes++ «tally»
	} «tally»
	if n.role == Candidate && n.votes > Cluster/2 { «quorum»
		n.role = Leader                          // 3/5 là đủ «win»
		n.broadcast(AppendEntries{Term: n.term}) // heartbeat rỗng «win»
	}
}

func (n *Node) onClientWrite(cmd string) { // chỉ leader nhận ghi «append»
	n.log = append(n.log, Entry{Term: n.term, Cmd: cmd}) «append»
	n.replicate() // AppendEntries{Term, Prev, Entries, CommitIndex} «replicate»
}

func (n *Node) onAppendEntries(req AppendEntries) AppendReply { «ae»
	if req.Term < n.term { // leader cũ «ae»
		return AppendReply{Term: n.term} «ae»
	} «ae»
	n.becomeFollower(req.Term) «ae»
	n.resetElectionTimer() «ae»
	if !n.logMatches(req.PrevIndex, req.PrevTerm) { «match»
		return AppendReply{Term: n.term} «match»
	} «match»
	n.appendFrom(req.PrevIndex, req.Entries) // xoá từ entry lệch term, nối phần mới «match»
	lastNew := req.PrevIndex + len(req.Entries) «fcommit»
	if req.CommitIndex > n.commitIndex { «fcommit»
		n.commitIndex = min(req.CommitIndex, lastNew) «fcommit»
	} «fcommit»
	n.applyUpTo(n.commitIndex) «ack»
	return AppendReply{Term: n.term, OK: true, Match: lastNew} «ack»
}

func (n *Node) onAppendReply(from string, res AppendReply) {
	if res.Term > n.term {
		n.becomeFollower(res.Term)
		return
	}
	if !res.OK { «backoff»
		n.nextIndex[from]-- // lùi prev, gửi lại «backoff»
		return «backoff»
	} «backoff»
	n.matchIndex[from] = res.Match «commit»
	idx := n.majorityMatchIndex() // index mà >= 3 node đã lưu «commit»
	if idx > n.commitIndex && n.termAt(idx) == n.term { «commit»
		n.commitIndex = idx «commit»
	} «commit»
	n.applyUpTo(n.commitIndex) // chạy lệnh vào state machine «commit»
	n.replyClientsUpTo(n.commitIndex) «commit»
}
`,
  },
  node: {
    file: 'raft.ts',
    source: `// raft.ts: lõi Raft rút gọn, node nào cũng chạy cùng code này
class RaftNode {
  onElectionTimeout() {                       // lâu không nghe leader «timeout»
    this.term += 1; «campaign»
    this.role = "candidate"; «campaign»
    this.votedFor = this.id; this.votes = 1;  // tự bầu cho mình «campaign»
    this.broadcast({ type: "RequestVote", term: this.term, from: this.id, lastIndex: this.lastIndex(), lastTerm: this.lastTerm() }); «campaign»
  }

  onRequestVote(req: RequestVote): VoteReply { «vote»
    if (req.term > this.term) this.becomeFollower(req.term); «vote»
    const grant = req.term === this.term «vote»
      && (this.votedFor === null || this.votedFor === req.from) «vote»
      && this.logUpToDate(req.lastIndex, req.lastTerm); // không bầu cho log cũ hơn «vote»
    if (grant) { this.votedFor = req.from; this.resetElectionTimer(); } «vote»
    return { term: this.term, grant }; «vote»
  }

  onVoteReply(res: VoteReply) { «tally»
    if (res.term === this.term && res.grant) this.votes += 1; // bỏ qua phiếu của term cũ «tally»
    if (this.role === "candidate" && this.votes > CLUSTER / 2) { «quorum»
      this.role = "leader";                   // 3/5 là đủ «win»
      this.broadcast({ type: "AppendEntries", term: this.term, entries: [] }); // heartbeat «win»
    }
  }

  onClientWrite(cmd: string) {                // chỉ leader nhận ghi «append»
    this.log.push({ term: this.term, cmd }); «append»
    this.replicate();                         // AppendEntries(term, prev, entries, commitIndex) «replicate»
  }

  onAppendEntries(req: AppendEntries): AppendReply { «ae»
    if (req.term < this.term) return { term: this.term, ok: false }; // leader cũ «ae»
    this.becomeFollower(req.term); this.resetElectionTimer(); «ae»
    if (!this.logMatches(req.prevIndex, req.prevTerm)) return { term: this.term, ok: false }; «match»
    this.appendFrom(req.prevIndex, req.entries); // xoá từ entry lệch term, nối phần mới «match»
    const lastNew = req.prevIndex + req.entries.length; «fcommit»
    if (req.commitIndex > this.commitIndex) this.commitIndex = Math.min(req.commitIndex, lastNew); «fcommit»
    this.applyUpTo(this.commitIndex); «ack»
    return { term: this.term, ok: true, match: lastNew }; «ack»
  }

  onAppendReply(from: string, res: AppendReply) {
    if (res.term > this.term) return this.becomeFollower(res.term);
    if (!res.ok) { this.nextIndex[from] -= 1; return; } // lùi prev, gửi lại «backoff»
    this.matchIndex[from] = res.match; «commit»
    const n = this.majorityMatchIndex();      // index mà >= 3 node đã lưu «commit»
    if (n > this.commitIndex && this.termAt(n) === this.term) this.commitIndex = n; «commit»
    this.applyUpTo(this.commitIndex);         // chạy lệnh vào state machine «commit»
    this.replyClientsUpTo(this.commitIndex); «commit»
  }
}
`,
  },
  java: {
    file: 'RaftNode.java',
    source: `// RaftNode.java: lõi Raft rút gọn, node nào cũng chạy cùng code này
class RaftNode {
  void onElectionTimeout() {                  // lâu không nghe leader «timeout»
    term++; «campaign»
    role = Role.CANDIDATE; «campaign»
    votedFor = id; votes = 1;                 // tự bầu cho mình «campaign»
    broadcast(new RequestVote(term, id, lastIndex(), lastTerm())); «campaign»
  }

  VoteReply onRequestVote(RequestVote req) { «vote»
    if (req.term() > term) becomeFollower(req.term()); «vote»
    boolean grant = req.term() == term «vote»
        && (votedFor == null || votedFor.equals(req.from())) «vote»
        && logUpToDate(req.lastIndex(), req.lastTerm()); // không bầu cho log cũ hơn «vote»
    if (grant) { votedFor = req.from(); resetElectionTimer(); } «vote»
    return new VoteReply(term, grant); «vote»
  }

  void onVoteReply(VoteReply res) { «tally»
    if (res.term() == term && res.grant()) votes++; // bỏ qua phiếu của term cũ «tally»
    if (role == Role.CANDIDATE && votes > CLUSTER / 2) { «quorum»
      role = Role.LEADER;                     // 3/5 là đủ «win»
      broadcast(AppendEntries.heartbeat(term)); «win»
    }
  }

  void onClientWrite(String cmd) {            // chỉ leader nhận ghi «append»
    log.add(new Entry(term, cmd)); «append»
    replicate();                              // AppendEntries(term, prev, entries, commitIndex) «replicate»
  }

  AppendReply onAppendEntries(AppendEntries req) { «ae»
    if (req.term() < term) return AppendReply.reject(term); // leader cũ «ae»
    becomeFollower(req.term()); resetElectionTimer(); «ae»
    if (!logMatches(req.prevIndex(), req.prevTerm())) return AppendReply.reject(term); «match»
    appendFrom(req.prevIndex(), req.entries()); // xoá từ entry lệch term, nối phần mới «match»
    int lastNew = req.prevIndex() + req.entries().size(); «fcommit»
    if (req.commitIndex() > commitIndex) commitIndex = Math.min(req.commitIndex(), lastNew); «fcommit»
    applyUpTo(commitIndex); «ack»
    return new AppendReply(term, true, lastNew); «ack»
  }

  void onAppendReply(String from, AppendReply res) {
    if (res.term() > term) { becomeFollower(res.term()); return; }
    if (!res.ok()) { nextIndex.merge(from, -1, Integer::sum); return; } // lùi prev, gửi lại «backoff»
    matchIndex.put(from, res.match()); «commit»
    int n = majorityMatchIndex();             // index mà >= 3 node đã lưu «commit»
    if (n > commitIndex && termAt(n) == term) commitIndex = n; «commit»
    applyUpTo(commitIndex);                   // chạy lệnh vào state machine «commit»
    replyClientsUpTo(commitIndex); «commit»
  }
}
`,
  },
  csharp: {
    file: 'RaftNode.cs',
    source: `// RaftNode.cs: lõi Raft rút gọn, node nào cũng chạy cùng code này
partial class RaftNode
{
    void OnElectionTimeout()                  // lâu không nghe leader «timeout»
    {
        term++; «campaign»
        role = Role.Candidate; «campaign»
        votedFor = id; votes = 1;             // tự bầu cho mình «campaign»
        Broadcast(new RequestVote(term, id, LastIndex(), LastTerm())); «campaign»
    }

    VoteReply OnRequestVote(RequestVote req) «vote»
    { «vote»
        if (req.Term > term) BecomeFollower(req.Term); «vote»
        bool grant = req.Term == term «vote»
            && (votedFor is null || votedFor == req.From) «vote»
            && LogUpToDate(req.LastIndex, req.LastTerm); // không bầu cho log cũ hơn «vote»
        if (grant) { votedFor = req.From; ResetElectionTimer(); } «vote»
        return new VoteReply(term, grant); «vote»
    }

    void OnVoteReply(VoteReply res) «tally»
    { «tally»
        if (res.Term == term && res.Grant) votes++; // bỏ qua phiếu của term cũ «tally»
        if (role == Role.Candidate && votes > Cluster / 2) «quorum»
        {
            role = Role.Leader;               // 3/5 là đủ «win»
            Broadcast(AppendEntries.Heartbeat(term)); «win»
        }
    }

    void OnClientWrite(string cmd)            // chỉ leader nhận ghi «append»
    { «append»
        log.Add(new Entry(term, cmd)); «append»
        Replicate();                          // AppendEntries(term, prev, entries, commitIndex) «replicate»
    }

    AppendReply OnAppendEntries(AppendEntries req) «ae»
    { «ae»
        if (req.Term < term) return AppendReply.Reject(term); // leader cũ «ae»
        BecomeFollower(req.Term); ResetElectionTimer(); «ae»
        if (!LogMatches(req.PrevIndex, req.PrevTerm)) return AppendReply.Reject(term); «match»
        AppendFrom(req.PrevIndex, req.Entries); // xoá từ entry lệch term, nối phần mới «match»
        int lastNew = req.PrevIndex + req.Entries.Count; «fcommit»
        if (req.CommitIndex > commitIndex) commitIndex = Math.Min(req.CommitIndex, lastNew); «fcommit»
        ApplyUpTo(commitIndex); «ack»
        return new AppendReply(term, true, lastNew); «ack»
    }

    void OnAppendReply(string from, AppendReply res)
    {
        if (res.Term > term) { BecomeFollower(res.Term); return; }
        if (!res.Ok) { nextIndex[from]--; return; } // lùi prev, gửi lại «backoff»
        matchIndex[from] = res.Match; «commit»
        int n = MajorityMatchIndex();         // index mà >= 3 node đã lưu «commit»
        if (n > commitIndex && TermAt(n) == term) commitIndex = n; «commit»
        ApplyUpTo(commitIndex);               // chạy lệnh vào state machine «commit»
        ReplyClientsUpTo(commitIndex); «commit»
    }
}
`,
  },
  rust: {
    file: 'raft.rs',
    source: `// raft.rs: lõi Raft rút gọn, node nào cũng chạy cùng code này
impl Node {
    fn on_election_timeout(&mut self) {       // lâu không nghe leader «timeout»
        self.term += 1; «campaign»
        self.role = Role::Candidate; «campaign»
        self.voted_for = Some(self.id); self.votes = 1; // tự bầu cho mình «campaign»
        self.broadcast(Msg::RequestVote { term: self.term, from: self.id, last_index: self.last_index(), last_term: self.last_term() }); «campaign»
    }

    fn on_request_vote(&mut self, req: RequestVote) -> VoteReply { «vote»
        if req.term > self.term { self.become_follower(req.term); } «vote»
        let grant = req.term == self.term «vote»
            && self.voted_for.map_or(true, |v| v == req.from) «vote»
            && self.log_up_to_date(req.last_index, req.last_term); // không bầu cho log cũ hơn «vote»
        if grant { self.voted_for = Some(req.from); self.reset_election_timer(); } «vote»
        VoteReply { term: self.term, grant } «vote»
    }

    fn on_vote_reply(&mut self, res: VoteReply) { «tally»
        if res.term == self.term && res.grant { self.votes += 1; } // bỏ qua phiếu của term cũ «tally»
        if self.role == Role::Candidate && self.votes > CLUSTER / 2 { «quorum»
            self.role = Role::Leader;         // 3/5 là đủ «win»
            self.broadcast(Msg::heartbeat(self.term)); «win»
        }
    }

    fn on_client_write(&mut self, cmd: String) { // chỉ leader nhận ghi «append»
        self.log.push(Entry { term: self.term, cmd }); «append»
        self.replicate();                     // AppendEntries(term, prev, entries, commit_index) «replicate»
    }

    fn on_append_entries(&mut self, req: AppendEntries) -> AppendReply { «ae»
        if req.term < self.term { return AppendReply::reject(self.term); } // leader cũ «ae»
        self.become_follower(req.term); self.reset_election_timer(); «ae»
        if !self.log_matches(req.prev_index, req.prev_term) { return AppendReply::reject(self.term); } «match»
        self.append_from(req.prev_index, &req.entries); // xoá từ entry lệch term, nối phần mới «match»
        let last_new = req.prev_index + req.entries.len(); «fcommit»
        if req.commit_index > self.commit_index { self.commit_index = req.commit_index.min(last_new); } «fcommit»
        self.apply_up_to(self.commit_index); «ack»
        AppendReply { term: self.term, ok: true, matched: last_new } «ack»
    }

    fn on_append_reply(&mut self, from: NodeId, res: AppendReply) {
        if res.term > self.term { return self.become_follower(res.term); }
        if !res.ok { *self.next_index.entry(from).or_default() -= 1; return; } // lùi prev, gửi lại «backoff»
        self.match_index.insert(from, res.matched); «commit»
        let n = self.majority_match_index();  // index mà >= 3 node đã lưu «commit»
        if n > self.commit_index && self.term_at(n) == self.term { self.commit_index = n; } «commit»
        self.apply_up_to(self.commit_index);  // chạy lệnh vào state machine «commit»
        self.reply_clients_up_to(self.commit_index); «commit»
    }
}
`,
  },
};

function build(inputs: Record<string, unknown>) {
  const crash = inputs.crash !== false;
  const partition = inputs.partition === true;

  const r = recorder<S>({
    nodes: IDS.map((id, i) => ({
      id,
      role: 'follower',
      term: 0,
      voted: null,
      log: [],
      commit: 0,
      kv: '',
      timer: [72, 48, 85, 60, 92][i],
      votes: 0,
    })),
    msgs: [],
    part: null,
    client: null,
  });
  const s = r.state;
  const nd = (i: number) => s.nodes[i];
  const group = (i: number) => (s.part ? s.part.findIndex((g) => g.includes(i)) : 0);
  const cut = (a: number, b: number) => group(a) !== group(b);
  const others = (i: number) => [0, 1, 2, 3, 4].filter((j) => j !== i);
  const send = (from: number, tos: number[], text: string, tone: Tone, tag: string) => {
    s.msgs = tos.map((to) => ({
      key: `${tag}-${from}-${to}`,
      from,
      to,
      text,
      tone,
      drop: nd(to).role === 'down' || nd(from).role === 'down' || cut(from, to),
    }));
  };
  const tick = (by: number) => {
    for (const n of s.nodes) if (n.role === 'follower' || n.role === 'candidate') n.timer = Math.max(0, n.timer - by);
  };
  const applyUpTo = (n: Node, c: number) => {
    n.commit = c;
    n.kv = n.log
      .slice(0, c)
      .map((e) => e.cmd)
      .join(', ');
  };
  const becomeFollower = (n: Node, term: number) => {
    if (term > n.term) n.voted = null;
    n.term = term;
    n.role = 'follower';
    n.votes = 0;
  };
  const startElection = (i: number, tag: string) => {
    const n = nd(i);
    n.term += 1;
    n.role = 'candidate';
    n.voted = n.id;
    n.votes = 1;
    n.timer = 100;
    send(i, others(i), `Vote? t${n.term}`, 'dns', tag);
  };
  /** Các node nhận được RequestVote của candidate i đều bầu (log của họ không mới hơn). */
  const grantVotes = (i: number, tag: string) => {
    const c = nd(i);
    const granted: number[] = [];
    const replies: Msg[] = [];
    for (const m of s.msgs) {
      if (m.drop) continue;
      const v = nd(m.to);
      if (c.term > v.term) becomeFollower(v, c.term);
      if (v.voted === null || v.voted === c.id) {
        v.voted = c.id;
        v.timer = 100;
        granted.push(m.to);
        replies.push({ key: `${tag}-${m.to}`, from: m.to, to: i, text: '✓ phiếu', tone: 'ok' });
      } else {
        replies.push({ key: `${tag}-${m.to}`, from: m.to, to: i, text: '✗ đã bầu', tone: 'danger' });
      }
    }
    s.msgs = replies;
    c.votes = 1 + granted.length;
    return granted;
  };
  const becomeLeader = (i: number, tag: string) => {
    const n = nd(i);
    n.role = 'leader';
    n.votes = 0;
    send(i, others(i), `HB t${n.term}`, 'app', tag);
    for (const m of s.msgs) if (!m.drop) nd(m.to).timer = 100;
  };
  const replicate = (i: number, tag: string) => {
    const L = nd(i);
    const idx = L.log.length;
    send(i, others(i), `Append #${idx}`, 'app', tag);
  };
  /** Follower nhận AppendEntries: chép log của leader, trả ok. Trả về số node đang lưu entry. */
  const followersStore = (i: number, tag: string, skip: number[] = []) => {
    const L = nd(i);
    const replies: Msg[] = [];
    let stored = 1;
    for (const m of s.msgs) {
      if (m.drop || skip.includes(m.to)) continue;
      const f = nd(m.to);
      becomeFollower(f, L.term);
      f.voted = f.voted ?? L.id;
      f.timer = 100;
      f.log = L.log.map((e) => ({ ...e }));
      stored += 1;
      replies.push({ key: `${tag}-${m.to}`, from: m.to, to: i, text: `ok #${L.log.length}`, tone: 'ok' });
    }
    s.msgs = replies;
    return stored;
  };

  const L0 = 1; // S2 là leader đầu tiên

  /* ---------- 1. Bầu leader ---------- */
  r.step({
    title: 'Khởi đầu: 5 node, chưa có leader',
    note: (
      <>
        <p>
          Năm server (S1–S5) cùng chạy một state machine, ví dụ một kho key-value. Mục tiêu của Raft: cả 5 thống nhất được{' '}
          <b>cùng một chuỗi lệnh theo cùng thứ tự</b>, kể cả khi vài node chết hoặc mạng chập chờn.
        </p>
        <p>
          Lúc đầu ai cũng là <b>follower</b> ở <b>term 0</b>. Mỗi node có một đồng hồ <b>election timeout</b> (thanh dưới vòng tròn),
          được chọn <i>ngẫu nhiên</i>, ví dụ trong khoảng 150–300 ms như bài báo Raft (etcd mặc định heartbeat 100 ms, election timeout
          1000 ms, rồi tự cộng thêm phần ngẫu nhiên). Follower chỉ ngồi chờ tin từ leader; hết giờ mà chưa nghe gì thì nó tự
          đứng ra ứng cử.
        </p>
      </>
    ),
    log: log.os('cluster: 5 node, majority = 3'),
  });

  r.step(
    {
      title: 'Đồng hồ chạy: S2 hết timeout trước',
      note: (
        <>
          <p>
            Không ai gửi heartbeat nên mọi đồng hồ đều giảm. Vì timeout của S2 ngắn nhất, S2 hết giờ trước. Đây là lý do timeout phải{' '}
            <b>ngẫu nhiên</b>: nếu cả 5 node cùng hết giờ một lúc, chúng sẽ cùng ứng cử và chia nhau phiếu, không ai đủ đa số.
          </p>
        </>
      ),
      code: 'raft:@timeout',
      log: log.warn('S2: election timeout'),
    },
    () => tick(48),
  );

  r.step(
    {
      title: 'S2 thành candidate, term 1, gửi RequestVote',
      note: (
        <>
          <p>
            S2 tăng <b>term</b> lên 1, chuyển sang <b>candidate</b>, tự bỏ phiếu cho mình rồi gửi <code>RequestVote</code> tới 4 node còn
            lại. Trong yêu cầu có term mới và thông tin entry cuối cùng trong log của S2 (lúc này log rỗng).
          </p>
          <p>
            <b>Term</b> giống như số nhiệm kỳ: tăng dần, mỗi term có tối đa một leader. Node nào thấy term lớn hơn của mình thì biết thông
            tin của mình đã cũ.
          </p>
        </>
      ),
      code: 'raft:@campaign',
      log: log.app('S2: term=1, candidate, RequestVote → all'),
    },
    () => startElection(L0, 'rv1'),
  );

  r.step(
    {
      title: 'Các follower bỏ phiếu cho S2',
      note: (
        <>
          <p>
            Mỗi follower thấy term 1 lớn hơn term 0 của mình, nên cập nhật term. Trong term 1 chúng <b>chưa bầu cho ai</b>, và log của S2
            không cũ hơn log của chúng, nên cả bốn đều trả lời <b>✓ phiếu</b> rồi reset đồng hồ.
          </p>
          <p>
            Quy tắc quan trọng: <b>mỗi node chỉ bầu một lần trong mỗi term</b> (lưu <code>votedFor</code> xuống đĩa). Nhờ vậy không thể có
            hai leader trong cùng một term.
          </p>
        </>
      ),
      code: 'raft:@vote',
      log: log.net('S1,S3,S4,S5 → S2: vote granted (term 1)'),
    },
    () => {
      grantVotes(L0, 'gv1');
    },
  );

  r.step(
    {
      title: 'Đủ đa số: S2 là leader của term 1',
      note: (
        <>
          <p>
            S2 chỉ cần <b>3/5 phiếu</b> (tính cả phiếu của chính nó) là thắng; phiếu thứ 4, thứ 5 chỉ là dư. Đa số quan trọng vì hai nhóm
            đa số bất kỳ <b>luôn giao nhau</b> ít nhất một node. Node chung đó không thể bầu cho hai người khác nhau trong cùng term.
          </p>
          <p>
            Ngay khi lên làm leader, S2 gửi <b>heartbeat</b> (một <code>AppendEntries</code> rỗng) để các follower biết đã có leader và
            reset đồng hồ, không ai ứng cử nữa.
          </p>
        </>
      ),
      code: 'raft:@tally,@quorum,@win',
      log: log.ok('S2: LEADER term 1 (5/5 phiếu, cần 3)'),
    },
    () => becomeLeader(L0, 'hb1'),
  );

  /* ---------- 2. Sao chép log ---------- */
  r.step(
    {
      title: 'Client gửi lệnh ghi SET x=1',
      note: (
        <>
          <p>
            Mọi lệnh ghi đều đi qua leader. (Nếu client gửi nhầm cho follower, follower trả lời "leader là S2".) S2 chưa thực thi ngay mà
            chỉ <b>nối lệnh vào cuối log</b> của nó ở vị trí #1, đánh dấu term 1. Entry này chưa commit (màu xám).
          </p>
        </>
      ),
      code: 'raft:@append',
      log: log.app('client → S2: SET x=1'),
    },
    () => {
      s.msgs = [];
      nd(L0).log.push({ term: 1, cmd: 'x=1' });
      s.client = { text: 'SET x=1 → S2 … đang chờ', tone: 'app' };
      tick(25);
    },
  );

  r.step(
    {
      title: 'Leader gửi AppendEntries #1',
      note: (
        <>
          <p>
            S2 gửi <code>AppendEntries</code> chứa entry mới tới mọi follower, kèm <b>prevIndex/prevTerm</b>: vị trí và term của entry ngay
            trước nó. Follower dùng thông tin này để kiểm tra log của mình có khớp với leader tới điểm đó hay không.
          </p>
        </>
      ),
      code: 'raft:@replicate',
      log: log.net('S2 → all: AppendEntries(term 1, entries=[x=1])'),
    },
    () => replicate(L0, 'ae1'),
  );

  r.step(
    {
      title: 'Follower lưu entry và trả lời ok (S5 chậm)',
      note: (
        <>
          <p>
            S1, S3, S4 kiểm tra term (1 = 1, hợp lệ), log khớp, rồi ghi entry xuống đĩa và trả lời <b>ok</b>. S5 đang bận (GC, mạng
            chậm…), chưa trả lời kịp.
          </p>
          <p className="muted">Follower chỉ lưu entry, chưa chạy lệnh vào state machine vì entry chưa được commit.</p>
        </>
      ),
      code: 'raft:@ae,@match,@ack',
      log: log.net('S1,S3,S4 → S2: ok match=1'),
    },
    () => {
      followersStore(L0, 'ok1', [4]);
    },
  );

  r.step(
    {
      title: 'Đa số đã lưu: commit và apply x=1',
      note: (
        <>
          <p>
            S2 đếm: chính nó + S1 + S3 + S4 = 4 node đã lưu entry #1, vượt đa số 3. Entry được <b>commit</b>: từ giờ Raft đảm bảo nó{' '}
            <b>không bao giờ mất</b>, vì bất kỳ leader tương lai nào cũng phải có phiếu của ít nhất một node trong nhóm đa số này, mà node đó
            chỉ bầu cho log ít nhất mới bằng log của nó.
          </p>
          <p className="muted">
            Điều kiện <code>termAt(n) == term</code> trong handler trả lời AppendEntries: leader chỉ tự commit bằng cách đếm bản sao với entry <b>của term hiện tại</b>. Ở đây entry #1 thuộc term 1,
            đúng term của S2, nên đếm được. (Vì sao có quy tắc này: xem tab Giải thích.)
          </p>
          <p>
            S2 <b>apply</b> lệnh vào state machine (<code>x=1</code>) rồi mới trả lời client "OK". Không cần chờ S5: một node chậm không
            làm cả cụm chậm.
          </p>
        </>
      ),
      code: 'raft:@commit',
      log: log.ok('S2: commitIndex=1, apply x=1 → client OK'),
    },
    () => {
      s.msgs = [];
      applyUpTo(nd(L0), 1);
      s.client = { text: 'SET x=1 → OK (đã commit)', tone: 'ok' };
    },
  );

  r.step(
    {
      title: 'Heartbeat tiếp theo báo commitIndex cho follower',
      note: (
        <>
          <p>
            Heartbeat kế tiếp mang <code>commitIndex = 1</code>. Follower biết entry #1 đã commit nên apply <code>x=1</code> vào state machine
            của mình. S5 lúc này mới nhận được entry, vừa lưu vừa apply luôn.
          </p>
          <p>Leader luôn đi trước một nhịp; follower bắt kịp ngay ở lần liên lạc kế tiếp.</p>
        </>
      ),
      code: 'raft:@fcommit,@ack',
      log: log.net('S2 → all: HB(commitIndex=1); followers apply x=1'),
    },
    () => {
      send(L0, others(L0), 'HB c=1', 'app', 'hb2');
      for (const j of others(L0)) {
        nd(j).log = nd(L0).log.map((e) => ({ ...e }));
        applyUpTo(nd(j), 1);
        nd(j).timer = 100;
      }
    },
  );

  /* ---------- 3. Sự cố ---------- */
  let leader = L0;
  let nextTerm = 2;

  if (crash) {
    r.step(
      {
        title: 'Leader S2 bị sập',
        note: (
          <>
            <p>
              Máy S2 mất điện. Không còn ai gửi heartbeat. Entry <code>x=1</code> có an toàn không? Có: nó đã nằm trên đĩa của đa số (thật
              ra là cả 4 node còn lại).
            </p>
            <p>Client gửi tiếp lệnh ghi sẽ bị timeout, phải chờ cụm bầu leader mới.</p>
          </>
        ),
        log: log.warn('S2 crashed'),
      },
      () => {
        s.msgs = [];
        nd(L0).role = 'down';
        s.client = { text: 'SET … → S2: timeout, chờ leader mới', tone: 'danger' };
        [65, 0, 50, 35, 80].forEach((t, i) => (nd(i).timer = t));
      },
    );
  }

  if (partition && !crash) {
    /* ---- Chia cắt mạng: leader cũ ở phía thiểu số ---- */
    r.step(
      {
        title: 'Mạng bị chia cắt: {S1, S2} | {S3, S4, S5}',
        note: (
          <>
            <p>
              Một switch hỏng làm mạng tách đôi. S2 <b>vẫn chạy</b> và vẫn tưởng mình là leader, nhưng heartbeat của nó chỉ tới được S1. Ba
              node bên kia không nghe gì nữa.
            </p>
            <p>
              Đây là tình huống nguy hiểm nhất của hệ phân tán: <b>split brain</b>. Hãy xem Raft ngăn hai leader cùng nhận ghi như thế nào.
            </p>
          </>
        ),
        log: log.warn('network partition: {S1,S2} | {S3,S4,S5}'),
      },
      () => {
        s.part = [[0, 1], [2, 3, 4]];
        send(L0, others(L0), 'HB t1', 'app', 'hb3');
        nd(0).timer = 100;
        for (const j of [2, 3, 4]) nd(j).timer = [0, 0, 55, 25, 70][j];
      },
    );
    r.step(
      {
        title: 'S4 hết timeout, ứng cử term 2',
        note: (
          <>
            <p>
              S4 hết giờ trước, tăng term lên 2, gửi RequestVote. Yêu cầu tới S1 và S2 bị rơi (màu đỏ) vì đứt mạng. Log của S4 có entry #1
              term 1, đầy đủ như log của S3, S5.
            </p>
          </>
        ),
        code: 'raft:@timeout,@campaign',
        log: log.app('S4: term=2, candidate'),
      },
      () => startElection(3, 'rv2'),
    );
    r.step(
      {
        title: 'S3, S5 bầu cho S4: 3/5, S4 là leader term 2',
        note: (
          <>
            <p>
              S4 + S3 + S5 = <b>3 phiếu</b>, đúng bằng đa số của <b>cả cụm 5 node</b>. Phía {'{S1, S2}'} chỉ có 2 node nên{' '}
              <b>không bao giờ</b> gom đủ 3 phiếu hay 3 bản sao. Tối đa một phía có thể tiến lên.
            </p>
          </>
        ),
        code: 'raft:@tally,@quorum,@win',
        log: log.ok('S4: LEADER term 2 (3/5)'),
      },
      () => {
        grantVotes(3, 'gv2');
        becomeLeader(3, 'hb4');
      },
    );
    r.step(
      {
        title: 'Client A ghi y=2 vào leader cũ S2',
        note: (
          <>
            <p>
              Một client vẫn nói chuyện với S2. S2 (term 1) nối <code>y=2</code> vào log ở vị trí #2 và gửi AppendEntries. Chỉ S1 nhận được
              và trả ok: 2/5 node, <b>không đủ đa số</b>. Entry #2 không bao giờ được commit, nên S2 không trả lời OK cho client.
            </p>
          </>
        ),
        code: 'raft:@append,@replicate',
        log: [log.app('client A → S2: SET y=2'), log.warn('S2: chỉ 2/5 lưu #2 → không commit')],
      },
      () => {
        nd(1).log.push({ term: 1, cmd: 'y=2' });
        nd(0).log.push({ term: 1, cmd: 'y=2' });
        send(1, others(1), 'Append #2', 'app', 'ae2');
        s.client = { text: 'A: SET y=2 → S2 … treo (không đủ đa số)', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Client B ghi z=3 vào leader mới S4: commit',
        note: (
          <>
            <p>
              Phía đa số hoạt động bình thường. S4 nối <code>z=3</code> ở vị trí #2 (term 2), S3 và S5 lưu, 3/5 → <b>commit</b> và apply.
              Cụm vẫn phục vụ ghi dù 2 node bị cô lập.
            </p>
          </>
        ),
        code: 'raft:@commit',
        log: log.ok('S4: commit #2 (z=3), 3/5'),
      },
      () => {
        nd(3).log.push({ term: 2, cmd: 'z=3' });
        send(3, others(3), 'Append #2', 'app', 'ae3');
        followersStore(3, 'ok3');
        for (const j of [2, 3, 4]) applyUpTo(nd(j), 2);
        s.client = { text: 'B: SET z=3 → S4: OK · A: vẫn treo', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Mạng nối lại: S2 thấy term 2 và lùi xuống',
        note: (
          <>
            <p>
              Heartbeat term 2 của S4 tới được S2. S2 thấy term lớn hơn term của mình nên lập tức <b>trở thành follower</b>. Ngược lại, nếu
              S2 gửi gì tới S3–S5 với term 1, chúng sẽ từ chối vì term đã cũ.
            </p>
          </>
        ),
        code: 'raft:@ae',
        log: log.net('S4 → S1,S2: AppendEntries(term 2); S2 → follower'),
      },
      () => {
        s.part = null;
        send(3, others(3), 'HB t2', 'app', 'hb5');
        becomeFollower(nd(0), 2);
        becomeFollower(nd(1), 2);
        nd(0).voted = null;
        nd(1).voted = null;
        s.client = { text: 'A: SET y=2 → lỗi, thử lại với S4', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Log lệch bị ghi đè: y=2 biến mất',
        note: (
          <>
            <p>
              Ở vị trí #2, S1 và S2 có <code>t1 y=2</code> còn leader có <code>t2 z=3</code>. Leader thử gửi với prev = (#2, t2): không khớp,
              follower trả <code>ok: false</code>. Leader lùi <code>nextIndex</code> một bậc và gửi lại với prev = (#1, t1): khớp. Follower xoá
              từ entry lệch đầu tiên (#2) rồi nối <code>z=3</code> của leader. <code>y=2</code> mất, nhưng điều đó an toàn vì nó{' '}
              <b>chưa từng được commit</b> và client A chưa từng nhận OK.
            </p>
            <p>Quy tắc: chỉ entry đã commit mới được bảo đảm. Leader không bao giờ xoá log của chính nó; chỉ follower bị ghi đè.</p>
          </>
        ),
        code: 'raft:@match,@backoff',
        log: log.ok('S1,S2: overwrite #2 → z=3, apply'),
      },
      () => {
        for (const j of [0, 1]) {
          nd(j).log = nd(3).log.map((e) => ({ ...e }));
          applyUpTo(nd(j), 2);
          nd(j).timer = 100;
        }
        s.msgs = [0, 1].map((j) => ({ key: `ok5-${j}`, from: j, to: 3, text: 'ok #2', tone: 'ok' as Tone }));
      },
    );
    leader = 3;
  }

  if (crash && !partition) {
    r.step(
      {
        title: 'Không còn heartbeat: S4 hết timeout trước',
        note: (
          <p>
            Các follower vẫn đếm ngược. Đồng hồ của S4 cạn trước. Thời gian từ lúc leader chết tới lúc có leader mới chính là{' '}
            <b>khoảng mất khả năng ghi</b>; thường chỉ vài trăm ms.
          </p>
        ),
        code: 'raft:@timeout',
        log: log.warn('S4: election timeout'),
      },
      () => {
        tick(35);
      },
    );
    r.step(
      {
        title: 'S4 ứng cử term 2',
        note: (
          <>
            <p>
              S4 tăng term lên 2 và gửi RequestVote kèm <b>lastLogIndex=1, lastLogTerm=1</b>. Gói gửi cho S2 bị mất vì S2 đã chết.
            </p>
            <p>
              Follower chỉ bầu cho candidate có log <b>ít nhất mới bằng</b> log của mình. Nhờ vậy leader mới luôn có đủ mọi entry đã commit.
            </p>
          </>
        ),
        code: 'raft:@timeout,@campaign',
        log: log.app('S4: term=2, RequestVote(lastLog=#1 t1)'),
      },
      () => startElection(3, 'rv2'),
    );
    r.step(
      {
        title: 'S1, S3, S5 bầu cho S4',
        note: (
          <p>
            Log của S4 (#1, term 1) bằng log của họ, nên họ bầu. Với S2 đã chết, cụm còn 4 node, nhưng đa số vẫn tính trên <b>5</b>: cần 3
            phiếu. S4 có 4.
          </p>
        ),
        code: 'raft:@vote',
        log: log.net('S1,S3,S5 → S4: vote granted (term 2)'),
      },
      () => {
        grantVotes(3, 'gv2');
      },
    );
    r.step(
      {
        title: 'S4 là leader term 2',
        note: (
          <p>
            S4 gửi heartbeat. Entry <code>x=1</code> vẫn còn nguyên trong log của leader mới: dữ liệu đã commit sống sót qua việc mất leader.
          </p>
        ),
        code: 'raft:@quorum,@win',
        log: log.ok('S4: LEADER term 2'),
      },
      () => {
        becomeLeader(3, 'hb4');
        s.client = { text: 'Leader mới là S4, client chuyển sang S4', tone: 'app' };
      },
    );
    leader = 3;
  }

  if (crash && partition) {
    r.step(
      {
        title: 'Thêm sự cố: mạng tách {S1, S3} | {S4, S5}',
        note: (
          <>
            <p>
              Trong khi S2 đang chết, mạng còn bị chia đôi. Bốn node còn sống tách thành hai nhóm, mỗi nhóm 2 node. Hãy đoán xem: có bầu được
              leader không?
            </p>
          </>
        ),
        log: log.warn('network partition: {S1,S3} | {S4,S5}'),
      },
      () => {
        s.part = [[0, 2, 1], [3, 4]];
        tick(35);
      },
    );
    r.step(
      {
        title: 'S4 ứng cử term 2: chỉ được 2/5 phiếu',
        note: (
          <p>
            S4 hết giờ, xin phiếu ở term 2. Chỉ S5 nghe được và bầu. 2 phiếu &lt; 3, S4 vẫn là candidate. Các yêu cầu tới S1, S3 rơi giữa
            đường, tới S2 thì không ai nhận.
          </p>
        ),
        code: 'raft:@timeout,@campaign,@vote',
        log: log.warn('S4: term 2, chỉ 2/5 phiếu'),
      },
      () => {
        startElection(3, 'rv2');
        grantVotes(3, 'gv2');
      },
    );
    r.step(
      {
        title: 'Phía bên kia: S1 ứng cử term 2, cũng chỉ 2/5',
        note: (
          <>
            <p>
              S1 cũng hết giờ, cũng xin phiếu ở term 2 và được S3 bầu. Hai candidate, mỗi bên 2 phiếu, <b>không ai thắng</b>. Hết timeout
              ngẫu nhiên, họ sẽ thử term 3, 4… nhưng chừng nào mạng còn chia 2/2 thì không bên nào đủ 3.
            </p>
            <p>
              Raft chọn <b>an toàn hơn sẵn sàng</b>: thà không phục vụ ghi còn hơn có hai leader. Đây là chữ C trong định lý CAP.
            </p>
          </>
        ),
        code: 'raft:@tally,@quorum',
        log: log.warn('S1: term 2, chỉ 2/5 phiếu → không có leader'),
      },
      () => {
        nd(3).timer = 40;
        nd(4).timer = 60;
        nd(2).timer = 45;
        startElection(0, 'rv3');
        grantVotes(0, 'gv3');
        s.client = { text: 'SET … → lỗi: cụm không có leader', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Mạng nối lại, S5 ứng cử term 3 và thắng',
        note: (
          <>
            <p>
              Mạng lành lại. S5 hết timeout trước, ứng cử <b>term 3</b>. Mọi node còn sống đang ở term 2, thấy term 3 lớn hơn nên bỏ trạng
              thái candidate, quên phiếu cũ và bầu cho S5: 4/5 phiếu.
            </p>
          </>
        ),
        code: 'raft:@vote,@tally,@quorum,@win',
        log: log.ok('S5: LEADER term 3 (4/5)'),
      },
      () => {
        s.part = null;
        nd(0).role = 'follower';
        nd(0).votes = 0;
        nd(3).role = 'follower';
        nd(3).votes = 0;
        nd(4).term = 2;
        startElection(4, 'rv4');
        grantVotes(4, 'gv4');
        becomeLeader(4, 'hb6');
        s.client = { text: 'Leader mới là S5, client chuyển sang S5', tone: 'app' };
      },
    );
    leader = 4;
    nextTerm = 3;
  }

  if (crash) {
    const L = nd(leader);
    r.step(
      {
        title: `Leader mới ${L.id} ghi z=3 và commit`,
        note: (
          <p>
            Client gửi <code>SET z=3</code> cho {L.id}. Entry vào vị trí #2 với term {nextTerm}, được 3 node còn lại lưu (S2 vẫn chết, gói tới
            S2 rơi). 4/5 ≥ 3 → commit, apply, trả OK. Cụm 5 node chịu được <b>2 node hỏng</b> cùng lúc.
          </p>
        ),
        code: 'raft:@append,@replicate,@commit',
        log: log.ok(`${L.id}: commit #2 (z=3)`),
      },
      () => {
        L.log.push({ term: L.term, cmd: 'z=3' });
        send(leader, others(leader), 'Append #2', 'app', 'ae5');
        followersStore(leader, 'ok6');
        for (const n of s.nodes) if (n.role !== 'down') applyUpTo(n, 2);
        s.client = { text: `SET z=3 → ${L.id}: OK`, tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'S2 khởi động lại và bắt kịp',
        note: (
          <>
            <p>
              S2 bật lại. Nó đọc từ đĩa <code>term=1</code>, <code>votedFor</code> và log (chỉ có <code>x=1</code>), rồi khởi động ở vai{' '}
              <b>follower</b>. Leader luôn khởi động lại như follower, không bao giờ tự cho mình là leader.
            </p>
            <p>
              Heartbeat term {L.term} của {L.id} tới: S2 cập nhật term, nhận entry #2 còn thiếu, apply <code>z=3</code>. Cả 5 node lại khớp
              nhau.
            </p>
          </>
        ),
        code: 'raft:@ae,@match,@fcommit,@ack',
        log: log.net(`${L.id} → S2: AppendEntries(#2); S2 bắt kịp`),
      },
      () => {
        const n2 = nd(1);
        n2.role = 'follower';
        n2.term = 1;
        s.msgs = [];
        send(leader, others(leader), `HB t${L.term}`, 'app', 'hb7');
        becomeFollower(n2, L.term);
        n2.log = L.log.map((e) => ({ ...e }));
        applyUpTo(n2, 2);
        n2.timer = 100;
      },
    );
  }

  if (!crash && !partition) {
    r.step(
      {
        title: 'Lệnh tiếp theo: SET y=2',
        note: (
          <p>
            Mọi lệnh ghi sau đều đi đúng một vòng: leader nối vào log → AppendEntries → đa số lưu → commit → apply → trả lời client. Mỗi lệnh
            ghi tốn ít nhất <b>1 RTT</b> giữa leader và follower nhanh nhất thứ hai, cộng thời gian ghi đĩa (fsync).
          </p>
        ),
        code: 'raft:@append,@replicate,@commit',
        log: log.ok('S2: commit #2 (y=2)'),
      },
      () => {
        nd(L0).log.push({ term: 1, cmd: 'y=2' });
        send(L0, others(L0), 'Append #2', 'app', 'ae6');
        followersStore(L0, 'ok7');
        for (const n of s.nodes) applyUpTo(n, 2);
        s.client = { text: 'SET y=2 → S2: OK', tone: 'ok' };
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Raft chia bài toán đồng thuận thành ba phần: <b>bầu leader</b> (timeout ngẫu nhiên + phiếu theo term), <b>sao chép log</b>{' '}
            (AppendEntries, commit khi đa số đã lưu), và <b>an toàn</b> (chỉ bầu node có log đủ mới, term cũ bị từ chối).
          </p>
          <p>
            Thử bật/tắt <b>Leader sập</b> và <b>Chia cắt mạng</b> trong tab Inputs: một leader cũ bị cô lập không thể commit gì, và khi mạng
            chia 2/2 thì cả cụm dừng ghi thay vì để hai leader cùng tồn tại.
          </p>
        </>
      ),
      log: log.ok('mọi node khớp log, đúng state machine'),
    },
    () => {
      s.msgs = [];
      s.part = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ROLE_TONE: Record<Role, Tone> = { follower: 'muted', candidate: 'dns', leader: 'app', down: 'danger' };
const ROLE_LABEL: Record<Role, string> = { follower: 'follower', candidate: 'candidate', leader: 'LEADER', down: 'sập' };

function msgPos(m: Msg): [number, number] {
  const [x1, y1] = POS[m.from];
  const [x2, y2] = POS[m.to];
  const f = m.drop ? 0.45 : 0.55;
  return [x1 + (x2 - x1) * f, y1 + (y2 - y1) * f];
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const leader = s.nodes.find((n) => n.role === 'leader');
  const maxTerm = Math.max(...s.nodes.map((n) => n.term));
  return (
    <Stage label="Mô phỏng Raft với 5 node">
      <Label x={20} y={30} size={16} weight={700}>
        Cụm 5 node · đa số = 3
      </Label>
      <Label x={20} y={52} size={14} tone="muted">
        term lớn nhất: {maxTerm} · leader: {leader ? `${leader.id} (t${leader.term})` : 'chưa có'}
      </Label>

      {/* Dây mạng giữa các node */}
      {POS.map((a, i) =>
        POS.slice(i + 1).map((b, k) => <Wire key={`w${i}-${k}`} from={a} to={b} tone="muted" dashed />),
      )}
      {s.msgs.map((m) => (
        <Wire key={`mw-${m.key}`} from={POS[m.from]} to={POS[m.to]} tone={m.drop ? 'danger' : m.tone} active={!m.drop} />
      ))}

      {/* Đường chia cắt mạng */}
      {s.part && <PartitionLine part={s.part} />}

      {s.nodes.map((n, i) => (
        <NodeView key={n.id} n={n} x={POS[i][0]} y={POS[i][1]} />
      ))}

      {s.msgs.map((m) => {
        const [x, y] = msgPos(m);
        return (
          <Packet
            key={m.key}
            x={x}
            y={y}
            layers={[{ text: m.drop ? `✗ ${m.text}` : m.text, tone: m.drop ? 'danger' : m.tone }]}
          />
        );
      })}

      {/* Bảng log */}
      <Label x={540} y={30} size={15} weight={700}>
        Log của từng node
      </Label>
      <Label x={940} y={30} size={13} tone="muted" anchor="end">
        ô xanh = đã commit
      </Label>
      {s.nodes.map((n, i) => {
        const y0 = 46 + i * 76;
        return (
          <g key={n.id}>
            <Label x={540} y={y0 + 20} size={15} weight={700} mono>
              {n.id}
            </Label>
            <Pill x={572} y={y0 + 5} text={`${ROLE_LABEL[n.role]} t${n.term}`} tone={ROLE_TONE[n.role]} solid={n.role === 'leader'} />
            <Slots
              x={700}
              y={y0 + 2}
              slotW={72}
              slotH={26}
              capacity={3}
              items={n.log.map((e, k) => ({
                id: `${k}-${e.term}-${e.cmd}`,
                text: `t${e.term} ${e.cmd}`,
                tone: k < n.commit ? 'ok' : 'muted',
              }))}
            />
            <Label x={572} y={y0 + 47} size={12} tone="muted" mono>
              commit={n.commit} · state: {'{'}
              {n.kv}
              {'}'}
            </Label>
          </g>
        );
      })}

      <Box x={530} y={436} w={410} h={88} title="Client" tone={s.client?.tone ?? 'muted'} active={!!s.client}>
        <text x={12} y={56} className="label" fontSize={14}>
          {s.client?.text ?? '(chưa gửi lệnh nào)'}
        </text>
      </Box>
    </Stage>
  );
}

function NodeView({ n, x, y }: { n: Node; x: number; y: number }) {
  const tone = ROLE_TONE[n.role];
  const down = n.role === 'down';
  return (
    <g className={`tone-${tone}`}>
      <circle
        cx={x}
        cy={y}
        r={NR}
        style={{
          fill: 'var(--tone-bg)',
          stroke: 'var(--tone)',
          strokeWidth: n.role === 'leader' ? 3.5 : 1.8,
          strokeDasharray: down ? '6 5' : undefined,
          filter: 'url(#sketch)',
          transition: 'stroke var(--dur), fill var(--dur)',
        }}
      />
      <text x={x} y={y - 12} textAnchor="middle" fontSize={17} fontWeight={700} className="label">
        {n.id}
      </text>
      <text x={x} y={y + 6} textAnchor="middle" fontSize={13} className="label tone-text">
        {ROLE_LABEL[n.role]}
      </text>
      <text x={x} y={y + 22} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
        t{n.term}
        {n.voted ? ` · bầu ${n.voted}` : ''}
      </text>
      {(n.role === 'follower' || n.role === 'candidate') && (
        <g>
          <rect x={x - 36} y={y + NR + 6} width={72} height={6} rx={3} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
          <rect
            x={x - 36}
            y={y + NR + 6}
            width={(72 * n.timer) / 100}
            height={6}
            rx={3}
            className={`tone-${n.timer < 20 ? 'danger' : 'kernel'}`}
            style={{ fill: 'var(--tone)', transition: 'width var(--dur)' }}
          />
        </g>
      )}
      {n.role === 'candidate' && <Pill x={x} y={y + NR + 18} anchor="middle" text={`phiếu ${n.votes}/5`} tone="dns" solid />}
    </g>
  );
}

function PartitionLine({ part }: { part: number[][] }) {
  // Hai cách chia được dùng trong bài
  const isA = part[0].length === 2 && part[0].includes(0) && part[0].includes(1);
  const from: [number, number] = isA ? [40, 140] : [150, 70];
  const to: [number, number] = isA ? [510, 335] : [290, 520];
  return (
    <g>
      <Wire from={from} to={to} tone="danger" dashed />
      <Label x={from[0] + (isA ? 0 : 8)} y={from[1] - 8} size={12} tone="danger" weight={700}>
        ✂ partition
      </Label>
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần Raft?</h2>
      <p>
        Một database chạy trên một máy thì chết theo máy đó. Muốn chịu lỗi, ta chạy nhiều bản sao. Nhưng nhiều bản sao lại sinh ra câu hỏi
        khó: <b>bản nào đúng?</b> Nếu hai máy cùng nhận ghi trong lúc mạng chập chờn, dữ liệu sẽ lệch nhau. Raft là một thuật toán{' '}
        <b>đồng thuận</b> (consensus): giúp N máy thống nhất một chuỗi lệnh duy nhất, miễn là đa số máy còn sống và liên lạc được.
      </p>
      <p>
        Ý tưởng gọi là <b>replicated state machine</b>: nếu mọi node chạy cùng chuỗi lệnh theo cùng thứ tự từ cùng trạng thái đầu, chúng sẽ
        cho cùng kết quả. Raft chỉ lo phần "cùng chuỗi lệnh".
      </p>

      <h2>Cách hoạt động</h2>
      <h3>1. Bầu leader</h3>
      <ul>
        <li>Mọi node bắt đầu là follower. Hết election timeout (ngẫu nhiên) mà không nghe leader thì thành candidate, tăng term, xin phiếu.</li>
        <li>
          Mỗi node bầu tối đa một phiếu mỗi term (<code>votedFor</code> và <code>currentTerm</code> được fsync trước khi trả lời), và chỉ bầu
          cho candidate có log ít nhất mới bằng mình.
        </li>
        <li>
          "Mới hơn" so theo thứ tự: entry cuối có <b>term lớn hơn</b> thì mới hơn; cùng term thì log <b>dài hơn</b> mới hơn. Log dài mà toàn
          entry term cũ vẫn thua log ngắn có entry term mới.
        </li>
        <li>Được đa số phiếu → leader. Gặp term lớn hơn (trong request hay reply) → lùi về follower ngay.</li>
        <li>Chia phiếu (không ai đủ đa số) → hết timeout ngẫu nhiên, thử lại với term mới.</li>
      </ul>
      <h3>2. Sao chép log</h3>
      <ul>
        <li>Leader nối lệnh vào log, gửi AppendEntries cho follower kèm prevIndex/prevTerm để kiểm tra log có khớp.</li>
        <li>Khi đa số đã lưu entry (của term hiện tại), leader commit, apply vào state machine và trả lời client.</li>
        <li>commitIndex được báo cho follower qua lần AppendEntries/heartbeat kế tiếp.</li>
      </ul>
      <h3>3. An toàn</h3>
      <p>
        Hai tập đa số bất kỳ luôn có ít nhất một node chung. Node chung đó (a) không bầu hai lần trong một term, nên mỗi term có tối đa một
        leader; (b) đang giữ mọi entry đã commit, và vì chỉ bầu cho log mới hơn, leader mới luôn có đủ các entry đó.
      </p>
      <h3>4. Vì sao chỉ commit entry của term hiện tại?</h3>
      <p>
        Đây là chi tiết hay bị bỏ qua (Figure 8 trong bài báo Raft). Giả sử leader term 4 thấy một entry <b>term 2</b> cũ đã nằm trên đa số
        node. Nó <b>không</b> được coi entry đó là commit chỉ vì đếm đủ bản sao: một node có log kết thúc bằng entry term 3 vẫn có thể thắng
        bầu cử (term 3 &gt; term 2) và ghi đè entry term 2 kia. Entry cũ chỉ được commit <i>gián tiếp</i>: khi một entry của term hiện tại
        nằm sau nó được đa số lưu, mọi entry đứng trước cũng commit theo.
      </p>
      <p>
        Hệ quả thực tế: ngay khi lên làm leader, node ghi một entry <b>no-op</b> của term mới. Commit được no-op là commit luôn mọi entry cũ
        còn treo, và leader biết chắc commitIndex hiện tại để phục vụ đọc.
      </p>

      <h2>Trả lời câu hỏi tự kiểm tra</h2>
      <p>
        <b>Raft đảm bảo chỉ có một leader trong một term bằng cách nào?</b> Ba thứ kết hợp: (1) muốn làm leader phải có phiếu của đa số
        trên <i>tổng số thành viên</i>; (2) mỗi node chỉ bỏ một phiếu mỗi term và ghi phiếu xuống đĩa nên restart cũng không bầu lại; (3) hai
        đa số bất kỳ giao nhau. Lưu ý: vẫn có thể có hai node <i>tự cho mình là leader</i> cùng lúc, nhưng ở <b>hai term khác nhau</b>; leader
        term cũ không commit được gì vì mọi follower đã thấy term mới sẽ từ chối nó.
      </p>
      <p>
        <b>Khi mạng bị chia cắt, Raft chọn gì?</b> Chọn nhất quán (CP): phía thiểu số không nhận ghi; nếu không phía nào có đa số (2/2) thì
        cả cụm ngừng ghi.
      </p>

      <h2>Kích thước cụm</h2>
      <table>
        <thead>
          <tr>
            <th>Số node</th>
            <th>Đa số</th>
            <th>Chịu được bao nhiêu node hỏng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>3</td>
            <td>2</td>
            <td>1</td>
          </tr>
          <tr>
            <td>4</td>
            <td>3</td>
            <td>1 (không hơn 3 node!)</td>
          </tr>
          <tr>
            <td>5</td>
            <td>3</td>
            <td>2</td>
          </tr>
          <tr>
            <td>7</td>
            <td>4</td>
            <td>3, nhưng mỗi lần ghi chậm hơn vì phải chờ nhiều node hơn</td>
          </tr>
        </tbody>
      </table>
      <p>Vì vậy cụm Raft gần như luôn có số node lẻ, thường là 3 hoặc 5.</p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Đa số tính trên số node còn sống."</b> Sai. Luôn tính trên tổng số thành viên của cụm. Nếu không, hai nửa của một mạng bị chia
          cắt đều tự cho mình là đa số.
        </li>
        <li>
          <b>"Leader chờ mọi follower trả lời."</b> Không. Chỉ chờ đa số, nên một follower chậm không làm chậm cả cụm.
        </li>
        <li>
          <b>"Ghi vào log là đã an toàn."</b> Chỉ entry đã <i>commit</i> mới an toàn. Entry chưa commit trên leader cũ có thể bị ghi đè (xem
          Inputs → Chia cắt mạng).
        </li>
        <li>
          <b>"Đọc từ leader luôn mới nhất."</b> Leader cũ bị cô lập vẫn tưởng mình là leader. Để đọc linearizable, leader phải xác nhận lại
          với đa số (ReadIndex) hoặc dựa vào lease. Đọc từ follower thì có thể thấy dữ liệu cũ (etcd: <code>--consistency=s</code>).
        </li>
        <li>
          <b>"Client nhận timeout nghĩa là ghi thất bại."</b> Không chắc. Leader có thể đã commit rồi chết trước khi trả lời. Client thử lại với
          leader mới có thể ghi <b>hai lần</b>; cần lệnh idempotent hoặc gắn (clientId, seq) để state machine bỏ lệnh trùng.
        </li>
        <li>
          <b>"Một node bị cô lập rồi quay lại thì vô hại."</b> Trong Raft gốc, nó tự tăng term liên tục trong lúc bị cô lập, quay lại với term
          rất lớn và làm leader đang khoẻ phải lùi xuống. Các bản cài đặt thật bật <b>PreVote</b> (hỏi thử trước khi tăng term) và{' '}
          <b>CheckQuorum</b> (leader không nghe được đa số thì tự lùi) để tránh.
        </li>
      </ul>

      <h2>Raft trong production</h2>
      <p>
        Raft chạy bên trong etcd (nơi Kubernetes lưu mọi object), Consul, CockroachDB, TiKV và Kafka (chế độ KRaft, thay ZooKeeper). Bạn hiếm
        khi tự viết Raft; bạn <b>vận hành</b> nó. Những thứ cần biết:
      </p>
      <ul>
        <li>
          <b>Độ trễ ghi = RTT tới đa số + fsync.</b> Đặt các node gần nhau (cùng region, khác zone) và dùng SSD. Ổ chậm làm fsync WAL lâu, leader
          gửi heartbeat trễ, follower tưởng leader chết và bầu lại liên tục.
        </li>
        <li>
          <b>Timeout</b>: etcd mặc định <code>--heartbeat-interval=100</code> (ms) và <code>--election-timeout=1000</code>. Quy tắc: heartbeat
          ≈ RTT giữa các node, election timeout ≥ 10× heartbeat. Đặt quá thấp → bầu lại vô cớ; quá cao → mất ghi lâu khi leader chết thật.
        </li>
        <li>
          <b>Log không dài mãi</b>: định kỳ chụp <b>snapshot</b> state machine rồi cắt log (etcd: <code>--snapshot-count</code>, cộng{' '}
          <code>etcdctl defrag</code> và compaction). Follower tụt quá xa nhận snapshot thay vì từng entry.
        </li>
        <li>
          <b>Đổi thành viên</b> phải đi qua Raft (thêm/bớt từng node một, hoặc joint consensus), không sửa file cấu hình rồi restart. Thêm node
          mới dưới dạng <i>learner</i> để nó bắt kịp log trước khi được tính vào đa số.
        </li>
        <li>
          <b>Metrics cần cảnh báo</b> (etcd): <code>etcd_server_has_leader</code> = 0, <code>etcd_server_leader_changes_seen_total</code> tăng
          liên tục, p99 <code>etcd_disk_wal_fsync_duration_seconds</code> &gt; 10 ms.
        </li>
      </ul>
      <pre>
        <code>{`# Xem ai là leader, term và raft index của từng member
etcdctl endpoint status --cluster -w table
etcdctl endpoint health --cluster

# Danh sách thành viên; thêm node mới dạng learner rồi promote
etcdctl member list -w table
etcdctl member add etcd4 --learner --peer-urls=http://10.0.0.4:2380
etcdctl member promote <member-id>

# Chuyển leader chủ động trước khi bảo trì máy leader
etcdctl move-leader <member-id>`}</code>
      </pre>
      <h3>Thực hành: tắt leader và xem bầu lại</h3>
      <pre>
        <code>{`# Chạy cụm 3 node (ví dụ bằng docker compose với image quay.io/coreos/etcd), rồi:
etcdctl endpoint status --cluster -w table      # cột IS LEADER, RAFT TERM
docker stop etcd1                               # giả sử etcd1 là leader
etcdctl --endpoints=etcd2:2379,etcd3:2379 endpoint status -w table
#   → leader mới, RAFT TERM tăng; ghi vẫn chạy với 2/3 node
docker stop etcd2                               # còn 1/3: mất đa số
etcdctl --endpoints=etcd3:2379 put k v          # → timeout, không ghi được
docker start etcd1 etcd2                        # đủ đa số lại, cụm tự hồi phục`}</code>
      </pre>
      <p>
        Xem thêm: <a href="#/lesson/heartbeat">Heartbeat & phát hiện lỗi</a>, <a href="#/lesson/two-phase-commit">Two-phase commit</a> (một
        cách khác để nhiều bên đồng ý, nhưng bị kẹt khi coordinator chết), <a href="#/lesson/wal-recovery">WAL & recovery</a> (log trên một
        máy).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'raft',
  section: 'dist',
  order: 601,
  level: 'Senior',
  title: 'Raft: bầu leader & sao chép log',
  short: 'Raft',
  summary: 'Các node bầu leader, leader sao chép log sang follower, và dữ liệu được commit khi đa số xác nhận.',
  code: [{ name: 'raft', lang: 'go', source: '', variants: RAFT, caption: 'Các handler chính của một node Raft (rút gọn)' }],
  inputs: [
    { key: 'crash', label: 'Leader sập sau khi commit', type: 'toggle', hint: 'S2 chết, cụm bầu leader mới' },
    {
      key: 'partition',
      label: 'Chia cắt mạng (partition)',
      type: 'toggle',
      hint: 'Tách cụm thành hai phía; chỉ phía đa số tiến lên được',
    },
  ],
  defaults: { crash: true, partition: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'muted', label: 'Follower / entry chưa commit' },
    { tone: 'dns', label: 'Candidate · RequestVote' },
    { tone: 'app', label: 'Leader · AppendEntries' },
    { tone: 'ok', label: 'Phiếu/ack · entry đã commit' },
    { tone: 'danger', label: 'Node sập · gói bị mất' },
    { tone: 'kernel', label: 'Election timeout còn lại' },
  ],
};

export default lesson;
