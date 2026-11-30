import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ================= Số liệu (tính thật) ================= */

const E = (() => {
  const viewers = 1_000_000;
  const connKB = 25; // RAM mỗi kết nối WebSocket (TLS + buffer)
  const connMaxPerNode = 50_000;
  const minNodes = Math.ceil(viewers / connMaxPerNode);
  const perNode = 21_000; // chạy ở ~40% để chịu mất 1 AZ
  const nodes = Math.ceil(viewers / perNode);
  const afterAzLoss = Math.ceil(viewers / (nodes - Math.ceil(nodes / 3)));
  const ramGB = (viewers * connKB) / 1e6;
  const commentsIn = 5_000; // bình luận/giây lúc bàn thắng
  const commentB = 150;
  const reactionsIn = 50_000;
  const naiveMsgs = commentsIn * viewers;
  const naiveGBs = (naiveMsgs * commentB) / 1e9;
  const naiveTbps = (naiveGBs * 8) / 1e3;
  const readable = 7; // người đọc được ~7 bình luận/giây
  const perBatch = 5;
  const batchMs = 500;
  const batchesPerSec = 1000 / batchMs;
  const shownPerSec = perBatch * batchesPerSec;
  const frameB = 600;
  const egressGBs = (viewers * batchesPerSec * frameB) / 1e9;
  const egressGbps = egressGBs * 8;
  const perNodeMbps = (perNode * batchesPerSec * frameB * 8) / 1e6;
  const pubRaw = commentsIn * nodes;
  const pubAgg = batchesPerSec * nodes;
  const slowKBs = 50; // client 4G yếu đọc được
  const naivePushKBs = (commentsIn * commentB) / 1e3;
  const bufGrowGBs = ((naivePushKBs - slowKBs) * perNode * 0.2) / 1e6; // 20% client chậm
  const replayGB = (commentsIn * commentB * 7200) / 1e9;
  // chi phí cho một buổi 2 giờ
  const hours = 2;
  const egressTB = (egressGBs * 3600 * hours) / 1e3;
  const costEgress = egressTB * 1e3 * 0.05;
  const costGw = nodes * 0.136 * hours;
  const costRedis = 6 * 0.35 * hours;
  const costKafka = 3 * hours;
  const costStore = 3 * 0.5 * hours;
  const costTotal = costEgress + costGw + costRedis + costKafka + costStore;
  const naiveEgressPB = (naiveGBs * 3600 * hours) / 1e6;
  const costNaive = naiveEgressPB * 1e6 * 0.05;
  return {
    viewers, connKB, connMaxPerNode, minNodes, perNode, nodes, afterAzLoss, ramGB, commentsIn, commentB, reactionsIn, naiveMsgs, naiveGBs, naiveTbps,
    readable, perBatch, batchMs, batchesPerSec, shownPerSec, frameB, egressGBs, egressGbps, perNodeMbps, pubRaw, pubAgg, slowKBs, naivePushKBs,
    bufGrowGBs, replayGB, hours, egressTB, costEgress, costGw, costRedis, costKafka, costStore, costTotal, naiveEgressPB, costNaive,
  };
})();

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const k = (n: number) =>
  n >= 1e9 ? `${fmt(n / 1e9)} tỉ` : n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)} triệu` : n >= 1e3 ? `${fmt(n / 1e3)}k` : fmt(n);
const usd = (n: number) => `$${fmt(n)}`;

/* ================= Code hiển thị ================= */

const LIVE: CodeFile['variants'] = {
  go: {
    file: 'live.go',
    source: `// live.go: nhận bình luận, gộp theo phòng, fan-out nhiều tầng (go-redis v9, kafka-go, coder/websocket; rút gọn)

// POST /rooms/{id}/comments
func (a *API) PostComment(ctx context.Context, u User, room, text string) error { «ingest»
	if ok, _ := a.rdb.SetNX(ctx, "rl:"+u.ID, 1, 2*time.Second).Result(); !ok { «limit»
		return ErrSlowDown // 1 bình luận / 2 s / người «limit»
	}
	if a.spam.Score(u, text) > 0.9 { «spam»
		return a.shadowBan(ctx, u, room, text) // chỉ người gửi thấy bình luận của mình «spam»
	}
	msg := kafka.Message{Key: []byte(room), Value: encode(u, text)} // key = phòng → 1 partition, giữ thứ tự «ingest»
	return a.kafka.WriteMessages(ctx, msg) «ingest»
}

// Mỗi phòng một aggregator (consumer duy nhất của partition), chạy mỗi 500 ms
func (g *Room) Flush(ctx context.Context) { «agg»
	b := Batch{Room: g.id}
	b.Comments = append(b.Comments, g.priority.Drain()...) // streamer, mod, VIP: luôn đi «prio»
	b.Comments = append(b.Comments, topK(g.pending, 5-len(b.Comments), score)...) // điểm cao, không trùng «sample»
	b.Counters = g.counts.SnapshotAndReset() // "GOAL" ×1,2k, ❤ +18k «count»
	id, _ := g.rdb.XAdd(ctx, &redis.XAddArgs{Stream: "feed:" + g.id, MaxLen: 240, Approx: true, Values: b.Map()}).Result() «seq»
	b.ID = id // id tăng dần trong phòng = thứ tự + con trỏ resume «seq»
	g.rdb.Publish(ctx, "room:"+g.id, b.Encode()) // 1 lần publish → mỗi gateway nhận 1 bản «pub»
	g.pending = g.pending[:0]
}

// Gateway: subscribe MỘT lần cho mỗi phòng, rồi tự phát cho kết nối của mình
func (gw *Gateway) Run(ctx context.Context, room string) { «fanout»
	for msg := range gw.rdb.Subscribe(ctx, "room:"+room).Channel() { «fanout»
		for _, c := range gw.conns(room) { // ~21.000 kết nối trên node này «fanout»
			select {
			case c.send <- msg.Payload: // hàng gửi có giới hạn (8 lô) «slow»
			default:
				c.dropOldest(msg.Payload) // client chậm: bỏ lô cũ, giữ lô mới «slow»
			}
		}
	}
}

// Kết nối lại: client gửi id lô cuối cùng đã thấy
func (gw *Gateway) Resume(ctx context.Context, c *Conn, room, lastID string) error { «resume»
	missed, err := gw.rdb.XRange(ctx, "feed:"+room, "("+lastID, "+").Result() // chỉ lô bị lỡ «resume»
	if err != nil {
		return err
	}
	for _, m := range missed {
		c.send <- m.Values["b"].(string) // client bỏ lô trùng theo id «resume»
	}
	return nil
}
`,
  },
  node: {
    file: 'live.ts',
    source: `// live.ts: nhận bình luận, gộp theo phòng, fan-out nhiều tầng (ioredis, kafkajs, ws; rút gọn)

// POST /rooms/:id/comments
export async function postComment(u: User, room: string, text: string) { «ingest»
  const ok = await redis.set(\`rl:\${u.id}\`, '1', 'PX', 2000, 'NX'); «limit»
  if (!ok) throw new SlowDown(); // 1 bình luận / 2 s / người «limit»
  if (spam.score(u, text) > 0.9) «spam»
    return shadowBan(u, room, text); // chỉ người gửi thấy bình luận của mình «spam»
  await producer.send({ topic: 'comments', messages: [{ key: room, value: encode(u, text) }] }); // key = phòng «ingest»
}

// Mỗi phòng một aggregator (consumer duy nhất của partition), chạy mỗi 500 ms
export async function flush(g: Room) { «agg»
  const comments = [...g.priority.drain()]; // streamer, mod, VIP: luôn đi «prio»
  comments.push(...topK(g.pending, 5 - comments.length, score)); // điểm cao, không trùng «sample»
  const counters = g.counts.snapshotAndReset(); // "GOAL" ×1,2k, ❤ +18k «count»
  const body = JSON.stringify({ comments, counters });
  const id = await redis.xadd(\`feed:\${g.id}\`, 'MAXLEN', '~', 240, '*', 'b', body); «seq»
  // id tăng dần trong phòng = thứ tự + con trỏ resume «seq»
  await redis.publish(\`room:\${g.id}\`, JSON.stringify({ id, comments, counters })); // 1 lần → mỗi gateway 1 bản «pub»
  g.pending.length = 0;
}

// Gateway: subscribe MỘT lần cho mỗi phòng, rồi tự phát cho kết nối của mình
sub.on('message', (channel: string, payload: string) => { «fanout»
  for (const ws of conns(channel)) { // ~21.000 kết nối trên node này «fanout»
    if (ws.bufferedAmount > 64 * 1024) { «slow»
      ws.pendingLatest = payload; continue; // client chậm: bỏ lô cũ, giữ lô mới nhất «slow»
    }
    ws.send(payload);
  }
});

// Kết nối lại: client gửi id lô cuối cùng đã thấy
export async function resume(ws: WebSocket, room: string, lastId: string) { «resume»
  const missed = await redis.xrange(\`feed:\${room}\`, \`(\${lastId}\`, '+'); // chỉ lô bị lỡ «resume»
  for (const [, fields] of missed) ws.send(fields[1]); // client bỏ lô trùng theo id «resume»
}
`,
  },
  java: {
    file: 'LiveComments.java',
    source: `// LiveComments.java: nhận bình luận, gộp theo phòng, fan-out nhiều tầng (Spring Kafka, Spring Data Redis, WebSocket; rút gọn)
@RestController
class CommentController {
  @PostMapping("/rooms/{room}/comments")
  ResponseEntity<?> post(@AuthenticationPrincipal User u, @PathVariable String room, @RequestBody String text) { «ingest»
    if (!Boolean.TRUE.equals(redis.opsForValue().setIfAbsent("rl:" + u.id(), "1", Duration.ofSeconds(2)))) «limit»
      return ResponseEntity.status(429).build(); // 1 bình luận / 2 s / người «limit»
    if (spam.score(u, text) > 0.9) return shadowBan(u, room, text); // chỉ người gửi thấy «spam»
    kafka.send("comments", room, encode(u, text)); // key = phòng → 1 partition, giữ thứ tự «ingest»
    return ResponseEntity.accepted().build();
  }
}

class RoomAggregator { // consumer duy nhất của partition phòng này
  @Scheduled(fixedRate = 500) «agg»
  void flush() {
    List<Comment> out = new ArrayList<>(priority.drain()); // streamer, mod, VIP: luôn đi «prio»
    out.addAll(topK(pending, 5 - out.size(), Comment::score)); // điểm cao, không trùng «sample»
    Map<String, Long> counters = counts.snapshotAndReset(); // "GOAL" ×1,2k, ❤ +18k «count»
    RecordId id = redis.opsForStream().add(StreamRecords.string(Map.of("b", json(out, counters))).withStreamKey("feed:" + room)); «seq»
    redis.opsForStream().trim("feed:" + room, 240, true); // id tăng dần = thứ tự + con trỏ resume «seq»
    redis.convertAndSend("room:" + room, json(id, out, counters)); // 1 lần → mỗi gateway 1 bản «pub»
    pending.clear();
  }
}

class GatewayListener implements MessageListener { // subscribe MỘT lần cho mỗi phòng «fanout»
  public void onMessage(Message msg, byte[] pattern) { «fanout»
    for (WebSocketSession s : sessions.of(new String(msg.getChannel()))) { // ~21.000 kết nối/node «fanout»
      ConcurrentWebSocketSessionDecorator d = (ConcurrentWebSocketSessionDecorator) s; // giới hạn 64 KB «slow»
      if (d.getBufferSize() > 64 * 1024) { latest.put(s.getId(), msg); continue; } // chậm: giữ lô mới nhất «slow»
      send(d, msg.getBody());
    }
  }

  void resume(WebSocketSession s, String room, String lastId) { «resume»
    var missed = redis.opsForStream().range("feed:" + room, Range.leftOpen(lastId, "+")); // chỉ lô bị lỡ «resume»
    missed.forEach(r -> send(s, r.getValue().get("b"))); // client bỏ lô trùng theo id «resume»
  }
}
`,
  },
  csharp: {
    file: 'LiveComments.cs',
    source: `// LiveComments.cs: nhận bình luận, gộp theo phòng, fan-out nhiều tầng (StackExchange.Redis, Confluent.Kafka; rút gọn)
app.MapPost("/rooms/{room}/comments", async (string room, CommentIn body, ClaimsPrincipal user) => «ingest»
{
    var uid = user.FindFirstValue("sub")!;
    if (!await redis.StringSetAsync($"rl:{uid}", 1, TimeSpan.FromSeconds(2), When.NotExists)) «limit»
        return Results.StatusCode(429); // 1 bình luận / 2 s / người «limit»
    if (spam.Score(uid, body.Text) > 0.9) return await ShadowBan(uid, room, body.Text); // chỉ người gửi thấy «spam»
    await producer.ProduceAsync("comments", new Message<string, string> { Key = room, Value = Encode(uid, body.Text) }); // key = phòng «ingest»
    return Results.Accepted();
});

// Mỗi phòng một aggregator (consumer duy nhất của partition), chạy mỗi 500 ms
async Task FlushAsync(Room g) «agg»
{
    var comments = g.Priority.Drain().ToList(); // streamer, mod, VIP: luôn đi «prio»
    comments.AddRange(TopK(g.Pending, 5 - comments.Count)); // điểm cao, không trùng «sample»
    var counters = g.Counts.SnapshotAndReset(); // "GOAL" ×1,2k, ❤ +18k «count»
    var id = await redis.StreamAddAsync($"feed:{g.Id}", "b", Json(comments, counters), maxLength: 240, useApproximateMaxLength: true); «seq»
    // id tăng dần trong phòng = thứ tự + con trỏ resume «seq»
    await sub.PublishAsync(RedisChannel.Literal($"room:{g.Id}"), Json(id, comments, counters)); // 1 lần → mỗi gateway 1 bản «pub»
    g.Pending.Clear();
}

// Gateway: subscribe MỘT lần cho mỗi phòng, rồi tự phát cho kết nối của mình
sub.Subscribe(RedisChannel.Literal($"room:{room}"), (_, payload) => «fanout»
{
    foreach (var c in Conns(room)) // ~21.000 kết nối trên node này «fanout»
        if (!c.Outbox.Writer.TryWrite(payload!)) // Channel giới hạn 8 lô, FullMode = DropOldest «slow»
            Metrics.SlowClientDrops.Add(1); // client chậm: bỏ lô cũ, giữ lô mới «slow»
});

// Kết nối lại: client gửi id lô cuối cùng đã thấy
async Task ResumeAsync(Conn c, string room, string lastId) «resume»
{
    var missed = await redis.StreamRangeAsync($"feed:{room}", lastId, "+"); // gồm cả lastId, bỏ phần tử đầu «resume»
    foreach (var e in missed.Skip(1)) await c.Outbox.Writer.WriteAsync(e["b"]!); // client bỏ lô trùng theo id «resume»
}
`,
  },
  rust: {
    file: 'live.rs',
    source: `// live.rs: nhận bình luận, gộp theo phòng, fan-out nhiều tầng (redis-rs, rdkafka, axum ws; rút gọn)

// POST /rooms/:room/comments
async fn post_comment(State(s): State<App>, u: User, Path(room): Path<String>, text: String) -> StatusCode { «ingest»
    let mut r = s.redis.clone();
    let ok: Option<String> = redis::cmd("SET").arg(format!("rl:{}", u.id)).arg(1).arg("NX").arg("PX").arg(2000).query_async(&mut r).await.unwrap_or(None); «limit»
    if ok.is_none() { return StatusCode::TOO_MANY_REQUESTS; } // 1 bình luận / 2 s / người «limit»
    if s.spam.score(&u, &text) > 0.9 { return shadow_ban(&s, &u, &room, &text).await; } // chỉ người gửi thấy «spam»
    let rec = FutureRecord::to("comments").key(&room).payload(&encode(&u, &text)); // key = phòng → 1 partition «ingest»
    s.kafka.send(rec, Duration::from_secs(1)).await.map_or(StatusCode::SERVICE_UNAVAILABLE, |_| StatusCode::ACCEPTED) «ingest»
}

// Mỗi phòng một aggregator (consumer duy nhất của partition), chạy mỗi 500 ms
async fn flush(g: &mut Room, r: &mut MultiplexedConnection) -> RedisResult<()> { «agg»
    let mut out: Vec<Comment> = g.priority.drain(..).collect(); // streamer, mod, VIP: luôn đi «prio»
    out.extend(top_k(&mut g.pending, 5 - out.len())); // điểm cao, không trùng «sample»
    let counters = g.counts.snapshot_and_reset(); // "GOAL" ×1,2k, ❤ +18k «count»
    let body = serde_json::to_string(&(&out, &counters)).unwrap();
    let id: String = r.xadd_maxlen(format!("feed:{}", g.id), StreamMaxlen::Approx(240), "*", &[("b", &body)]).await?; «seq»
    // id tăng dần trong phòng = thứ tự + con trỏ resume «seq»
    r.publish::<_, _, ()>(format!("room:{}", g.id), format!("{id}|{body}")).await?; // 1 lần → mỗi gateway 1 bản «pub»
    g.pending.clear();
    Ok(())
}

// Gateway: subscribe MỘT lần cho mỗi phòng, rồi tự phát cho kết nối của mình
async fn run_room(mut msgs: impl Stream<Item = Msg> + Unpin, conns: Conns) { «fanout»
    while let Some(m) = msgs.next().await { «fanout»
        let payload: Arc<str> = m.get_payload::<String>().unwrap().into();
        for c in conns.of(m.get_channel_name()) { // ~21.000 kết nối trên node này «fanout»
            if c.tx.try_send(payload.clone()).is_err() { // mpsc giới hạn 8 lô «slow»
                c.latest.store(payload.clone()); // client chậm: bỏ lô cũ, giữ lô mới «slow»
            }
        }
    }
}

// Kết nối lại: client gửi id lô cuối cùng đã thấy
async fn resume(r: &mut MultiplexedConnection, c: &Conn, room: &str, last_id: &str) -> RedisResult<()> { «resume»
    let missed: StreamRangeReply = r.xrange(format!("feed:{room}"), format!("({last_id}"), "+").await?; // chỉ lô bị lỡ «resume»
    for e in missed.ids { let _ = c.tx.send(e.get::<String>("b").unwrap().into()).await; } // client bỏ lô trùng theo id «resume»
    Ok(())
}
`,
  },
};

const CAP = `# capacity.txt: ước lượng cho một buổi livestream (số được tính trong code bài học)
người xem cùng lúc ............ ${fmt(E.viewers)}
RAM mỗi kết nối ............... ~${E.connKB} KB → ${fmt(E.ramGB)} GB cho cả tầng gateway
gateway tối thiểu (${k(E.connMaxPerNode)}/node) .. ${E.minNodes} node
gateway chạy thật (~${k(E.perNode)}/node) . ${E.nodes} node, 3 AZ; mất 1 AZ → ${fmt(E.afterAzLoss)}/node

bình luận vào lúc bàn thắng .... ${fmt(E.commentsIn)}/s × ${E.commentB} B
thả tim ....................... ${fmt(E.reactionsIn)}/s → chỉ đếm, không gửi từng cái

fan-out ngây thơ .............. ${fmt(E.commentsIn)} × ${fmt(E.viewers)} = ${k(E.naiveMsgs)} tin/s
  băng thông .................. ${fmt(E.naiveGBs)} GB/s ≈ ${fmt(E.naiveTbps)} Tbps
  người đọc được .............. ~${E.readable} bình luận/s

thiết kế: mỗi ${E.batchMs} ms một lô ≤ ${E.perBatch} bình luận + bộ đếm
  hiển thị .................... ${E.shownPerSec} bình luận/s mỗi người
  egress ${E.frameB} B/lô ............ ${E.egressGBs.toFixed(1)} GB/s ≈ ${E.egressGbps.toFixed(1)} Gbps
  mỗi gateway ................. ~${Math.round(E.perNodeMbps)} Mbps
pub/sub: thô ${fmt(E.commentsIn)} × ${E.nodes} gateway ... ${fmt(E.pubRaw)} tin/s
pub/sub: theo lô ${E.batchesPerSec} × ${E.nodes} ....... ${fmt(E.pubAgg)} tin/s
lưu để xem lại (2 giờ) ........ ${E.replayGB.toFixed(1)} GB / buổi

# config.yaml (rút gọn)
gateway:  { max_conns: 50000, send_queue: 8 batches, slow_client: drop_oldest, ping: 25s }
room:     { flush_every: 500ms, max_comments: 5, priority: [streamer, mod, vip] }
limits:   { per_user: 1/2s, slow_mode_at: 3000/s, dup_window: 10s }
client:   { reconnect: "full jitter, base 0.5s, cap 30s", resume: last_batch_id }
redis:    { feed_stream_maxlen: 240, pubsub: sharded (SPUBLISH) }

# Cassandra: lưu để xem lại (CQL)
CREATE TABLE comments (room text, minute int, id timeuuid, user_id text, body text,
  PRIMARY KEY ((room, minute), id)) WITH CLUSTERING ORDER BY (id ASC);
`;

const lineOf = (src: string, needle: string) => {
  const i = src.split('\n').findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`không thấy "${needle}"`);
  return i + 1;
};
const cp = (a: string, b?: string) => `capacity.txt:${lineOf(CAP, a)}${b ? `-${lineOf(CAP, b)}` : ''}`;

const EST_ROWS = [
  { what: 'Kết nối', calc: `${k(E.viewers)} × ${E.connKB} KB`, val: `${fmt(E.ramGB)} GB RAM`, so: `${E.nodes} gateway ở ~${k(E.perNode)}/node (tối đa ${k(E.connMaxPerNode)})` },
  { what: 'Bình luận vào', calc: `lúc bàn thắng`, val: `${fmt(E.commentsIn)}/s`, so: 'Ghi nhỏ, dễ: một partition chịu được' },
  { what: 'Fan-out thô', calc: `${fmt(E.commentsIn)} × ${k(E.viewers)}`, val: `${k(E.naiveMsgs)} tin/s`, so: `${fmt(E.naiveTbps)} Tbps: không thể, và không ai đọc nổi` },
  { what: 'Đọc được', calc: 'mắt người', val: `~${E.readable}/s`, so: `Chỉ gửi ${E.shownPerSec}/s: lấy mẫu + gộp` },
  { what: 'Egress', calc: `${k(E.viewers)} × ${E.batchesPerSec} lô × ${E.frameB} B`, val: `${E.egressGbps.toFixed(1)} Gbps`, so: `~${Math.round(E.perNodeMbps)} Mbps mỗi gateway` },
  { what: 'Pub/sub', calc: `${E.batchesPerSec} lô × ${E.nodes} gateway`, val: `${fmt(E.pubAgg)} tin/s`, so: `Thay vì ${fmt(E.pubRaw)}: gộp TRƯỚC khi phát` },
];

/* ================= Dòng bình luận mẫu ================= */

type Who = 'streamer' | 'mod' | 'vip' | 'user' | 'spam' | 'dup';
interface Cm {
  id: number;
  who: Who;
  name: string;
  text: string;
  score: number;
}
const STREAM: Cm[] = [
  { id: 1, who: 'dup', name: 'an_99', text: 'GOAL!!!', score: 0.2 },
  { id: 2, who: 'user', name: 'minh.t', text: 'cú sút từ 30 m, đỉnh thật', score: 0.82 },
  { id: 3, who: 'dup', name: 'k_lan', text: 'GOAL', score: 0.2 },
  { id: 4, who: 'spam', name: 'xx_bet', text: 'cược ngay tại b3t…', score: 0.01 },
  { id: 5, who: 'streamer', name: 'BLV Quang', text: 'Cảm ơn mọi người, 1 triệu mắt!', score: 1 },
  { id: 6, who: 'dup', name: 'hoa.n', text: 'goallll', score: 0.2 },
  { id: 7, who: 'user', name: 'tuan_k', text: 'thủ môn đứng sai vị trí', score: 0.71 },
  { id: 8, who: 'mod', name: 'mod_ha', text: 'Nhắc: không spam link nhé', score: 0.95 },
  { id: 9, who: 'user', name: 'bao.l', text: 'aaaa', score: 0.08 },
  { id: 10, who: 'vip', name: 'Fan cứng ★', text: 'Đội mình vô địch!', score: 0.9 },
  { id: 11, who: 'user', name: 'linh_p', text: 'replay góc khác đi BLV', score: 0.64 },
  { id: 12, who: 'spam', name: 'win88', text: 'nạp 100k tặng 200k', score: 0.02 },
];
const RANDOM_PICK = [1, 4, 6, 9, 3];
function picked(sample: Sample): number[] {
  if (sample === 'all') return STREAM.map((c) => c.id);
  if (sample === 'random') return RANDOM_PICK;
  const pri = STREAM.filter((c) => c.who === 'streamer' || c.who === 'mod' || c.who === 'vip').map((c) => c.id);
  const rest = STREAM.filter((c) => c.who === 'user')
    .sort((a, b) => b.score - a.score)
    .slice(0, E.perBatch - pri.length)
    .map((c) => c.id);
  return [...pri, ...rest];
}

/* ================= Mô hình ================= */

type Fanout = 'agg' | 'raw';
type Sample = 'smart' | 'random' | 'all';
type Incident = 'none' | 'gw' | 'hot' | 'storm';
type N = 'viewers' | 'writers' | 'gw' | 'api' | 'pubsub' | 'kafka' | 'agg' | 'store' | 'mod';
type ViewK = 'req' | 'est' | 'naive' | 'arch' | 'sample' | 'topo' | 'resume' | 'cost' | 'talk';

interface Stat {
  text: string;
  tone: Tone;
}
interface Metric {
  k: string;
  v: string;
  tone: Tone;
}
interface S {
  phase: number;
  view: ViewK;
  req: number;
  est: number;
  naive: number;
  shown: N[];
  hl: N[];
  bad: N[];
  pills: Partial<Record<N, Stat[]>>;
  pkt: null | { key: string; at: N; layers: PacketLayer[]; caption?: string };
  metrics: Metric[];
  dive: number;
  scale10: boolean;
  resume: number;
  cost: number;
  talk: number;
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'Ngây thơ', 'Kiến trúc', 'Đi sâu', 'Sự cố', 'Chi phí', 'Phỏng vấn'];
const FAN_LABEL: Record<Fanout, string> = {
  agg: 'Gộp ở aggregator, phát 2 lô/giây',
  raw: 'Phát bình luận thô, gateway tự lấy mẫu',
};
const SAMPLE_LABEL: Record<Sample, string> = {
  smart: 'Ưu tiên + điểm chất lượng + gộp trùng',
  random: 'Lấy mẫu ngẫu nhiên',
  all: 'Gửi tất cả',
};

function build(inputs: InputValues) {
  const fanout: Fanout = inputs.fanout === 'raw' ? 'raw' : 'agg';
  const sample: Sample = inputs.sample === 'random' || inputs.sample === 'all' ? (inputs.sample as Sample) : 'smart';
  const incident: Incident = (['none', 'gw', 'hot', 'storm'] as const).includes(inputs.incident as Incident)
    ? (inputs.incident as Incident)
    : 'gw';
  const pubRate = fanout === 'raw' ? E.pubRaw : E.pubAgg;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    naive: 0,
    shown: [],
    hl: [],
    bad: [],
    pills: {},
    pkt: null,
    metrics: [],
    dive: 0,
    scale10: false,
    resume: 0,
    cost: 0,
    talk: 0,
    status: { text: 'Đề bài: 1 triệu người xem một trận bóng, cùng bình luận', tone: 'muted' },
  });
  const s = r.state;
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const show = (...n: N[]) => n.forEach((x) => !s.shown.includes(x) && s.shown.push(x));
  const go = (at: N, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const met = (...rows: [string, string, Tone?][]) => {
    s.metrics = rows.map(([kk, v, t]) => ({ k: kk, v, tone: t ?? 'muted' }));
  };
  const step = (opts: Parameters<typeof r.step>[0], fn?: () => void) =>
    r.step(opts, () => {
      s.hl = [];
      s.pkt = null;
      fn?.();
    });

  /* ================= 1. Yêu cầu ================= */
  step(
    {
      title: 'Đề bài: 1 triệu người xem, một phòng bình luận',
      note: (
        <>
          <p>
            Chung kết bóng đá được phát trực tiếp. <b>1 triệu người</b> xem cùng một luồng, cùng một phòng bình luận. Lúc có bàn thắng,{' '}
            <b>{fmt(E.commentsIn)} bình luận/giây</b> và {fmt(E.reactionsIn)} lượt thả tim/giây đổ về.
          </p>
          <p>
            Đây là bài fan-out "1 → 1.000.000": một tin nhắn phải tới một triệu kết nối. Khác với chat 1-1 hay nhóm nhỏ, ở đây phía <b>đọc</b> lớn gấp
            một triệu lần phía ghi.
          </p>
        </>
      ),
      code: cp('người xem cùng lúc'),
      log: log.app(`room=final-2026 viewers=${fmt(E.viewers)} comments_peak=${fmt(E.commentsIn)}/s`),
    },
    () => {
      s.req = 0;
    },
  );
  step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <>
          <p>
            Người xem thấy bình luận chạy theo thời gian thực, gửi bình luận, thả tim. Bình luận của <b>BLV/streamer, mod, VIP</b> luôn hiện. Có bộ
            đếm tổng hợp ("❤ +18k", "1,2k người: GOAL"). Mod xoá được bình luận, chặn người spam. Xem lại sau buổi phát.
          </p>
          <p>Ngoài phạm vi: luồng video (CDN riêng), quà tặng có thanh toán, dịch tự động.</p>
        </>
      ),
      log: log.app('chức năng: realtime feed, post, reactions, priority, moderation, replay'),
    },
    () => {
      s.req = 1;
    },
  );
  step(
    {
      title: 'SLO: tới mắt người xem trong 2 giây, không quá 10 bình luận/giây',
      note: (
        <>
          <p>
            Từ lúc gửi tới lúc hiện ở người xem <b>p95 &lt; 2 s</b>. Mỗi người xem nhận <b>tối đa ~{E.shownPerSec} bình luận/giây</b> (hơn nữa thì
            không đọc được, máy yếu thì giật). Bình luận ưu tiên: <b>100%</b> được giao. Thứ tự trong phòng nhất quán. Kết nối lại <b>không mất, không
            trùng</b> lô nào trong 2 phút gần nhất.
          </p>
          <p>
            Đánh đổi chính: không phải bình luận nào cũng tới mọi người. Đây là <b>lựa chọn sản phẩm</b>, không phải lỗi kỹ thuật, và phải được chủ sản
            phẩm đồng ý.
          </p>
        </>
      ),
      log: log.app(`SLO: p95<2s, ≤${E.shownPerSec}/s per viewer, priority 100%, ordered, gapless resume`),
    },
    () => {
      s.req = 2;
      st('Không phải ai cũng thấy mọi bình luận: đó là yêu cầu, không phải lỗi', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  step(
    {
      title: `Ước lượng: ${fmt(E.ramGB)} GB RAM cho kết nối, ${E.nodes} gateway`,
      note: (
        <>
          <p>
            Mỗi kết nối WebSocket qua TLS tốn ~{E.connKB} KB (buffer đọc/ghi, trạng thái TLS, goroutine/handler). 1 triệu kết nối = {fmt(E.ramGB)} GB.
            Một node chịu tối đa {k(E.connMaxPerNode)} kết nối: tối thiểu {E.minNodes} node.
          </p>
          <p>
            Nhưng ta chạy <b>{E.nodes} node ở ~{k(E.perNode)}/node</b> trên 3 AZ: mất một AZ thì mỗi node còn lại nhận ~{fmt(E.afterAzLoss)}, vẫn dưới
            mức tối đa. Một node chết chỉ làm ~{k(E.perNode)} người kết nối lại.
          </p>
        </>
      ),
      code: cp('RAM mỗi kết nối', 'gateway chạy thật'),
      log: log.app(`conns=${fmt(E.viewers)} ram≈${fmt(E.ramGB)}GB nodes=${E.nodes} (min ${E.minNodes})`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 1;
      st('Chạy ở 40% để chịu mất cả một AZ', 'app');
    },
  );
  step(
    {
      title: `Fan-out thô: ${k(E.naiveMsgs)} tin/giây, ${fmt(E.naiveTbps)} Tbps`,
      note: (
        <>
          <p>
            Nếu mỗi bình luận tới mọi người: {fmt(E.commentsIn)} × {k(E.viewers)} = <b>{k(E.naiveMsgs)} tin/giây</b>, ~{fmt(E.naiveGBs)} GB/s. Không có
            mạng nào chở nổi, và kể cả chở được thì mắt người chỉ đọc ~{E.readable} bình luận/giây.
          </p>
          <p>
            Kết luận: cần <b>giảm trước khi nhân</b>. Phòng quyết định gửi cái gì (lấy mẫu, gộp), rồi mới nhân ra một triệu.
          </p>
        </>
      ),
      code: cp('fan-out ngây thơ', 'người đọc được'),
      log: log.warn(`naive fan-out = ${k(E.naiveMsgs)} msg/s ≈ ${fmt(E.naiveTbps)} Tbps`),
    },
    () => {
      s.est = 4;
      st('Giảm trước khi nhân', 'danger');
    },
  );
  step(
    {
      title: `Thiết kế: ${E.batchesPerSec} lô/giây mỗi người, ~${E.egressGbps.toFixed(1)} Gbps`,
      note: (
        <>
          <p>
            Mỗi {E.batchMs} ms, phòng gửi một <b>lô</b>: tối đa {E.perBatch} bình luận + các bộ đếm. Lô nén ~{E.frameB} byte. Egress: {k(E.viewers)} ×{' '}
            {E.batchesPerSec} × {E.frameB} B = <b>{E.egressGbps.toFixed(1)} Gbps</b>, ~{Math.round(E.perNodeMbps)} Mbps mỗi gateway: bình thường.
          </p>
          <p>
            Pub/sub giữa phòng và gateway: {E.batchesPerSec} lô × {E.nodes} gateway = <b>{fmt(E.pubAgg)} tin/s</b>. So với {fmt(E.pubRaw)} tin/s nếu
            phát từng bình luận thô.
          </p>
        </>
      ),
      code: cp('thiết kế:', 'pub/sub: theo lô'),
      log: log.app(`egress ≈ ${E.egressGbps.toFixed(1)} Gbps, pubsub ${fmt(E.pubAgg)}/s`),
    },
    () => {
      s.est = 6;
      st(`Từ ${fmt(E.naiveTbps)} Tbps xuống ${E.egressGbps.toFixed(1)} Gbps`, 'ok');
    },
  );

  /* ================= 3. Ngây thơ ================= */
  step(
    {
      title: 'Kiến trúc ngây thơ: nhận bình luận nào, đẩy ngay cho mọi kết nối',
      note: (
        <>
          <p>
            Bản đầu: Comment API ghi bình luận vào DB rồi <code>PUBLISH</code> lên Redis. Mỗi WebSocket server subscribe kênh phòng; nhận tin nào thì
            lặp qua mọi kết nối và <code>send()</code> ngay. Không lấy mẫu, không gộp.
          </p>
          <p>Với buổi phát 5.000 người xem và 20 bình luận/giây, mọi thứ mượt.</p>
        </>
      ),
      log: log.app('naive: POST → DB + PUBLISH; gateway: for each conn: send(comment)'),
    },
    () => {
      s.phase = 2;
      s.view = 'naive';
      s.naive = 0;
      st('Thử với 1 triệu người và bàn thắng phút 89', 'muted');
    },
  );
  step(
    {
      title: `Phút 89, bàn thắng: mỗi kết nối nhận ${fmt(E.commentsIn)} tin/giây`,
      note: (
        <>
          <p>
            Mỗi gateway giữ {k(E.perNode)} kết nối và phải gửi {fmt(E.commentsIn)} × {k(E.perNode)} = <b>{k(E.commentsIn * E.perNode)} lần send/giây</b>.
            CPU 100% chỉ để đóng khung WebSocket và mã hoá TLS. Card mạng mỗi node cần ~{fmt((E.commentsIn * E.perNode * E.commentB * 8) / 1e9)} Gbps.
          </p>
          <p>Trên điện thoại: app vẽ {fmt(E.commentsIn)} dòng/giây, giao diện đứng hình, pin tụt.</p>
        </>
      ),
      log: [log.warn(`gw: ${k(E.commentsIn * E.perNode)} sends/s, CPU 100%`), log.warn('client: UI frozen (5,000 DOM nodes/s)')],
    },
    () => {
      s.naive = 1;
      st('Server lẫn client đều không chịu nổi', 'danger');
    },
  );
  step(
    {
      title: 'Client chậm làm phình bộ nhớ gateway, rồi OOM',
      note: (
        <>
          <p>
            Người xem trên 4G yếu chỉ nhận được ~{E.slowKBs} KB/s, server đẩy {fmt(E.naivePushKBs)} KB/s. Phần chưa gửi được nằm trong buffer của kết nối
            đó và <b>lớn dần không giới hạn</b>. 20% client chậm × {k(E.perNode)} kết nối: buffer phình ~{E.bufGrowGBs.toFixed(1)} GB/giây.
          </p>
          <p>
            Vài giây sau node bị OOM kill. {k(E.perNode)} người kết nối lại cùng lúc vào các node khác, vốn cũng đang quá tải: <b>sập dây chuyền</b>.
          </p>
        </>
      ),
      log: [log.warn(`send buffers +${E.bufGrowGBs.toFixed(1)} GB/s`), log.warn('gw-17 OOMKilled → 21k reconnects'), log.warn('gw-18, gw-19 OOMKilled')],
    },
    () => {
      s.naive = 2;
      st('Một client chậm không được phép làm chậm cả node', 'danger');
    },
  );
  step(
    {
      title: 'Kết luận: phòng quyết định gửi gì, fan-out theo tầng, buffer có giới hạn',
      note: (
        <>
          <p>
            Ba nguyên tắc: (1) <b>giảm trước khi nhân</b>: một aggregator cho mỗi phòng lấy mẫu, gộp, đóng lô; (2) <b>fan-out theo tầng</b>: phòng →{' '}
            {E.nodes} gateway → {k(E.perNode)} kết nối mỗi gateway; (3) mỗi kết nối có <b>hàng gửi giới hạn</b>, client chậm thì bỏ lô cũ.
          </p>
          <p>Dựng lại từng hộp.</p>
        </>
      ),
      log: log.app('cần: room aggregator + tiered fan-out + bounded send queues'),
    },
    () => {
      s.naive = 3;
      st('Giảm → nhân theo tầng → giới hạn từng kết nối', 'ok');
    },
  );

  /* ================= 4. Kiến trúc ================= */
  step(
    {
      title: `Hộp 1: tầng gateway WebSocket, ${E.nodes} node trên 3 AZ`,
      note: (
        <>
          <p>
            Người xem kết nối qua load balancer L4 tới một <b>gateway</b> WebSocket. Gateway chỉ giữ kết nối và phát tin: không logic nghiệp vụ, không
            DB. Xác thực bằng JWT kiểm tại chỗ (không gọi auth service), nên kết nối lại hàng loạt không kéo sập auth.
          </p>
          <p>
            ~{k(E.perNode)} kết nối/node, ping mỗi 25 s để giữ NAT và phát hiện kết nối chết. Node biết phòng nào đang có người xem trên nó.
          </p>
        </>
      ),
      code: cp('gateway tối thiểu', 'gateway chạy thật'),
      log: log.net(`gw-01..gw-${E.nodes}: ~${fmt(E.perNode)} conns each`),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      show('viewers', 'gw');
      s.hl = ['viewers', 'gw'];
      s.pills = { viewers: [{ text: k(E.viewers), tone: 'app' }], gw: [{ text: `${E.nodes} node · 3 AZ`, tone: 'net' }, { text: `~${k(E.perNode)}/node`, tone: 'net' }] };
      go('gw', 'p-ws', ['WSS', 'join room:final']);
      met(['Kết nối', k(E.viewers), 'net'], ['RAM gateway', `${fmt(E.ramGB)} GB`, 'net'], ['Kết nối/node', `~${fmt(E.perNode)}`, 'ok']);
      st('Gateway: giữ kết nối và phát tin, không làm gì khác', 'app');
    },
  );
  step(
    {
      title: 'Hộp 2: Comment API giới hạn tốc độ, lọc spam, đẩy vào Kafka',
      note: (
        <>
          <p>
            Gửi bình luận đi đường riêng (HTTP), không qua gateway. Comment API: giới hạn <b>1 bình luận / 2 giây / người</b> (<code>SET rl:uid NX PX
            2000</code>), lọc trùng nội dung trong 10 giây, chấm điểm spam. Spam rõ ràng thì <b>shadow-ban</b>: người gửi vẫn thấy bình luận của mình,
            người khác thì không, nên bot không biết mình bị chặn.
          </p>
          <p>
            Bình luận hợp lệ vào Kafka với key = phòng: cả phòng nằm trong <b>một partition</b>, giữ đúng thứ tự. {fmt(E.commentsIn)} × {E.commentB} B ={' '}
            {((E.commentsIn * E.commentB) / 1e6).toFixed(2)} MB/s: rất nhỏ cho một partition.
          </p>
        </>
      ),
      code: 'live:@ingest,@limit,@spam',
      log: [log.app('POST /rooms/final/comments 202'), log.warn('rl:u:883 exists → 429'), log.warn('spam 0.97 xx_bet → shadow-ban')],
    },
    () => {
      show('writers', 'api', 'kafka', 'mod');
      s.hl = ['writers', 'api', 'kafka'];
      s.pills.writers = [{ text: `${fmt(E.commentsIn)}/s`, tone: 'app' }];
      s.pills.api = [{ text: '1 / 2 s / người', tone: 'kernel' }];
      s.pills.kafka = [{ text: 'key = phòng', tone: 'dns' }];
      s.pills.mod = [{ text: 'shadow-ban', tone: 'danger' }];
      go('api', 'p-post', ['POST', 'GOAL!!!']);
      met(['Bình luận vào', `${fmt(E.commentsIn)}/s`, 'app'], ['Bị giới hạn (429)', '~18%', 'kernel'], ['Spam bị chặn', '~6%', 'danger']);
      st('Chặn ở cửa ghi: rẻ hơn nhiều so với chặn sau khi đã nhân một triệu', 'app');
    },
  );
  step(
    {
      title: `Hộp 3: room aggregator gộp mỗi ${E.batchMs} ms thành một lô`,
      note: (
        <>
          <p>
            Mỗi phòng có đúng <b>một aggregator</b> (consumer duy nhất của partition phòng). Mỗi {E.batchMs} ms nó: lấy hết bình luận ưu tiên (BLV, mod,
            VIP), chọn thêm bình luận điểm cao cho đủ {E.perBatch}, cộng dồn bộ đếm (tim, "GOAL"), rồi đóng thành một lô.
          </p>
          <p>
            Đang chọn: <b>{SAMPLE_LABEL[sample]}</b>. Một người ghi duy nhất cho phòng nghĩa là thứ tự lô là thứ tự duy nhất mọi người xem đều thấy.
          </p>
        </>
      ),
      code: 'live:@agg,@prio,@sample,@count',
      log: log.app(`flush room:final → ${E.perBatch} comments + counters {❤:+9k, GOAL:1.2k}`),
    },
    () => {
      show('agg');
      s.hl = ['kafka', 'agg'];
      s.pills.agg = [{ text: `${E.perBatch} bình luận/lô`, tone: 'kernel' }, { text: '❤ +9k · GOAL 1,2k', tone: 'danger' }];
      go('agg', 'p-batch', [{ text: 'BATCH', tone: 'kernel' }, '5 cm + đếm']);
      met(['Bình luận vào', `${fmt(E.commentsIn)}/s`, 'app'], ['Bình luận ra', `${E.shownPerSec}/s`, 'ok'], ['Tỷ lệ giữ lại', `${((E.shownPerSec / E.commentsIn) * 100).toFixed(1)}%`, 'kernel']);
      st(`${fmt(E.commentsIn)} vào, ${E.shownPerSec} ra: phòng quyết định ai được thấy gì`, 'app');
    },
  );
  step(
    {
      title: 'Hộp 4: ghi lô vào stream có id tăng dần, rồi publish',
      note: (
        <>
          <p>
            Aggregator <code>XADD feed:final MAXLEN ~ 240</code>: Redis Stream giữ 240 lô gần nhất (2 phút), mỗi lô có <b>id tăng dần</b> trong phòng.
            Id này là thứ tự của phòng và cũng là <b>con trỏ resume</b> khi client kết nối lại.
          </p>
          <p>
            Sau đó <code>PUBLISH room:final</code>. Mỗi gateway subscribe kênh này <b>một lần</b>, không phải một lần cho mỗi người xem: {E.nodes}{' '}
            subscriber thay vì {k(E.viewers)}.
          </p>
        </>
      ),
      code: 'live:@seq,@pub',
      log: [log.app('XADD feed:final MAXLEN ~ 240 * → 1764487500123-0'), log.app(`PUBLISH room:final → ${E.nodes} subscribers`)],
    },
    () => {
      show('pubsub', 'store');
      s.hl = ['agg', 'pubsub', 'store'];
      s.pills.pubsub = [{ text: `${E.nodes} subscriber`, tone: 'dns' }, { text: `${fmt(pubRate)} tin/s`, tone: fanout === 'raw' ? 'danger' : 'dns' }];
      s.pills.store = [{ text: '240 lô · 2 phút', tone: 'ok' }];
      go('pubsub', 'p-pub', ['PUBLISH', 'id …123-0']);
      met(['Lô/giây', String(E.batchesPerSec), 'kernel'], ['Pub/sub ra', `${fmt(pubRate)} tin/s`, fanout === 'raw' ? 'danger' : 'ok'], ['Ring buffer', '2 phút', 'ok']);
      st('Một id cho cả thứ tự lẫn resume', 'ok');
    },
  );
  step(
    {
      title: `Hộp 5: gateway tự phát cho ${k(E.perNode)} kết nối của nó`,
      note: (
        <>
          <p>
            Gateway nhận một lô từ pub/sub, lặp qua các kết nối trong phòng đó trên node mình, đẩy vào <b>hàng gửi của từng kết nối</b>. Lô đã mã hoá
            một lần, chỉ copy con trỏ cho {k(E.perNode)} kết nối.
          </p>
          <p>
            Đây là tầng nhân thứ hai: phòng → {E.nodes} gateway (×{E.nodes}) → mỗi gateway {k(E.perNode)} kết nối (×{k(E.perNode)}). Tổng ×{k(E.viewers)},
            nhưng không chỗ nào phải nhân một triệu một mình.
          </p>
        </>
      ),
      code: 'live:@fanout',
      log: log.net(`gw-07: batch → ${fmt(E.perNode)} conns in 38 ms`),
    },
    () => {
      s.hl = ['pubsub', 'gw', 'viewers'];
      go('viewers', 'p-fan', [{ text: 'BATCH', tone: 'kernel' }, `× ${k(E.perNode)}`]);
      met(['Egress mỗi gateway', `~${Math.round(E.perNodeMbps)} Mbps`, 'net'], ['Phát 1 lô / node', '38 ms', 'ok'], ['Gửi → hiện p95', '1,1 s', 'ok']);
      st('Nhân theo tầng: ×48 rồi ×21k, không ai nhân ×1 triệu một mình', 'ok');
    },
  );
  step(
    {
      title: 'Client chậm: hàng gửi 8 lô, đầy thì bỏ lô cũ',
      note: (
        <>
          <p>
            Mỗi kết nối có hàng gửi <b>giới hạn 8 lô</b> (~4 giây). Client 4G chậm làm hàng đầy thì bỏ lô cũ nhất, giữ lô mới. Với bình luận trực tiếp,
            dữ liệu cũ 4 giây gần như vô giá trị; giữ nó lại chỉ làm chậm và tốn RAM.
          </p>
          <p>Bộ nhớ mỗi node nhờ vậy có trần cứng: {k(E.perNode)} × 8 lô × {E.frameB} B ≈ {((E.perNode * 8 * E.frameB) / 1e6).toFixed(0)} MB, bất kể mạng client tệ thế nào.</p>
        </>
      ),
      code: 'live:@slow',
      log: log.warn('conn c:88123 slow: dropped 3 old batches'),
    },
    () => {
      s.hl = ['gw'];
      s.pills.gw = [{ text: `${E.nodes} node · 3 AZ`, tone: 'net' }, { text: 'hàng gửi ≤ 8 lô', tone: 'ok' }, { text: 'chậm → bỏ lô cũ', tone: 'kernel' }];
      met(['RAM buffer tối đa/node', `${((E.perNode * 8 * E.frameB) / 1e6).toFixed(0)} MB`, 'ok'], ['Lô bị bỏ (client chậm)', '0,7%', 'kernel'], ['OOM', '0', 'ok']);
      st('Client chậm chỉ làm hại chính nó', 'ok');
    },
  );
  step(
    {
      title: 'Hộp 6: lưu để xem lại, tách khỏi đường nóng',
      note: (
        <>
          <p>
            Một consumer khác đọc cùng topic Kafka và ghi <b>mọi</b> bình luận hợp lệ (không chỉ bình luận được lấy mẫu) vào Cassandra, partition theo{' '}
            <code>(phòng, phút)</code> để không có partition khổng lồ. {E.replayGB.toFixed(1)} GB mỗi buổi.
          </p>
          <p>Ghi chậm hay Cassandra chết không ảnh hưởng người đang xem: đường xem trực tiếp chỉ phụ thuộc Kafka, aggregator, Redis và gateway.</p>
        </>
      ),
      code: cp('Cassandra', 'PRIMARY KEY'),
      log: log.app('replay-writer: 5,000 rows/s → comments((final, 1764), id)'),
    },
    () => {
      s.hl = ['kafka', 'store'];
      s.pills.store = [{ text: '240 lô · 2 phút', tone: 'ok' }, { text: 'Cassandra: tất cả', tone: 'ok' }];
      met(['Lưu xem lại', `${E.replayGB.toFixed(1)} GB/buổi`, 'ok'], ['Ghi Cassandra', `${fmt(E.commentsIn)}/s`, 'ok'], ['Ảnh hưởng tới live', 'không', 'ok']);
      st('Kiến trúc đủ 6 hộp. Giờ đi sâu vào 3 chỗ khó', 'ok');
    },
  );

  /* ================= 5. Đi sâu ================= */
  const pk = picked(sample);
  step(
    {
      title: `Đi sâu 1: 500 ms có ~2.500 bình luận, chọn ${sample === 'all' ? 'tất cả' : '5'}`,
      note: (
        <>
          {sample === 'smart' && (
            <p>
              Ưu tiên trước: BLV, mod, VIP <b>luôn đi</b>. Phần còn lại xếp theo điểm (độ dài, độ tin cậy tài khoản, lượt thích, mô hình chất lượng);
              "GOAL", "goallll" bị <b>gộp</b> thành bộ đếm "1,2k người: GOAL" thay vì chiếm chỗ. Spam đã bị chặn từ cửa.
            </p>
          )}
          {sample === 'random' && (
            <p>
              Lấy ngẫu nhiên 5 trên ~2.500. Công bằng theo nghĩa thống kê, nhưng phần lớn bình luận lúc bàn thắng là "GOAL" và "aaaa", nên lô toàn rác.
              Bình luận của BLV có xác suất ~0,2% được chọn: gần như không ai thấy.
            </p>
          )}
          {sample === 'all' && (
            <p>
              Gửi tất cả: lô 500 ms có ~2.500 bình luận, ~375 KB. Mỗi người nhận {fmt(E.commentsIn)} bình luận/giây; egress {fmt(E.naiveTbps)} Tbps. Đây
              chính là bản ngây thơ, chỉ là có đóng lô.
            </p>
          )}
          <p>Bảng bên phải: 12 bình luận mẫu trong một cửa sổ 500 ms, và những cái được chọn.</p>
        </>
      ),
      code: 'live:@prio,@sample,@count',
      log: log.app(`sample=${sample}: picked ${pk.length}/12 (window 500ms)`),
    },
    () => {
      s.phase = 4;
      s.view = 'sample';
      s.dive = 0;
      st(
        sample === 'smart' ? 'Ưu tiên + chất lượng + gộp: lô ít mà đủ ý' : sample === 'random' ? 'Ngẫu nhiên: lô toàn "GOAL" và spam' : 'Tất cả: không ai đọc nổi',
        sample === 'smart' ? 'ok' : 'danger',
      );
    },
  );
  step(
    {
      title: 'Gộp thay vì bỏ: bộ đếm làm đám đông "hiện diện"',
      note: (
        <>
          <p>
            Lấy mẫu bỏ đi 99,8% bình luận, nhưng cảm giác "cả triệu người đang hò reo" vẫn phải còn. Bộ đếm làm việc đó: <b>❤ +18k</b>,{' '}
            <b>1,2k người: GOAL</b>, hiển thị dưới dạng hiệu ứng. Đếm rẻ: aggregator chỉ cộng số, gửi một số mỗi lô.
          </p>
          <p>
            Thả tim ({fmt(E.reactionsIn)}/s) <b>không bao giờ</b> được phát từng cái. Ở quy mô lớn hơn, chính gateway/ingest đếm cục bộ rồi gửi tổng mỗi
            500 ms (tiền gộp), aggregator chỉ cộng các tổng.
          </p>
        </>
      ),
      code: 'live:@count',
      log: log.app('counters: ❤ +18,204 · GOAL 1,213 · "VAR?" 402'),
    },
    () => {
      s.dive = 1;
      st('Giữ cảm giác đám đông bằng con số, không bằng từng tin nhắn', 'ok');
    },
  );
  step(
    {
      title: `Đi sâu 2: fan-out theo tầng · ${FAN_LABEL[fanout]}`,
      note: (
        <>
          {fanout === 'agg' ? (
            <p>
              Aggregator gộp trước, chỉ publish {E.batchesPerSec} lô/giây. Pub/sub phát {fmt(E.pubAgg)} tin/s tới {E.nodes} gateway. Mọi người xem thấy{' '}
              <b>cùng một lô</b>, cùng thứ tự, cùng id: resume và kiểm duyệt (xoá một bình luận) đều đơn giản.
            </p>
          ) : (
            <p>
              Publish từng bình luận thô ({fmt(E.commentsIn)}/s), mỗi gateway tự lấy mẫu. Pub/sub phải phát {fmt(E.pubRaw)} tin/s cho một kênh. Mỗi
              gateway chọn mẫu khác nhau nên người xem ở hai node <b>thấy hai dòng bình luận khác nhau</b>; resume theo id khó vì không có lô chung.
            </p>
          )}
          <p>Ưu điểm duy nhất của phát thô: gateway có thể cá nhân hoá (ưu tiên bình luận của bạn bè). Cái giá là pub/sub nóng gấp {fmt(E.pubRaw / E.pubAgg)} lần.</p>
        </>
      ),
      code: fanout === 'agg' ? 'live:@agg,@pub,@fanout' : 'live:@pub,@fanout',
      log: log.app(`pubsub deliveries: ${fmt(pubRate)}/s (${fanout})`),
    },
    () => {
      s.view = 'topo';
      s.scale10 = false;
      st(fanout === 'agg' ? 'Gộp trước khi publish: pub/sub gần như không có việc' : `Pub/sub ${fmt(E.pubRaw)} tin/s trên một kênh`, fanout === 'agg' ? 'ok' : 'danger');
    },
  );
  step(
    {
      title: 'Lên 10 triệu người xem: thêm tầng relay',
      note: (
        <>
          <p>
            10 triệu người → {E.nodes * 10} gateway. Một kênh Redis pub/sub nằm trên <b>một shard</b> (kể cả sharded pub/sub). Phát thô: {fmt(E.pubRaw * 10)}{' '}
            tin/s trên một node: chết chắc. Theo lô: {fmt(E.pubAgg * 10)} tin/s: vẫn ổn, nhưng một node phải giữ {E.nodes * 10} subscriber.
          </p>
          <p>
            Thêm <b>tầng relay</b>: aggregator → 16 relay → mỗi relay ~30 gateway. Cây fan-out ba tầng, mỗi tầng nhân nhỏ. Đây chính là cách CDN và các
            hệ thống broadcast lớn làm.
          </p>
        </>
      ),
      log: log.app(`10M viewers: ${E.nodes * 10} gateways, raw=${fmt(E.pubRaw * 10)}/s agg=${fmt(E.pubAgg * 10)}/s → relay tier ×16`),
    },
    () => {
      s.scale10 = true;
      st('Mỗi tầng nhân nhỏ: ×16 → ×30 → ×21k', 'app');
    },
  );
  step(
    {
      title: 'Đi sâu 3: thứ tự và resume bằng id lô',
      note: (
        <>
          <p>
            Mỗi lô có id tăng dần trong phòng (id của Redis Stream). Client giữ <code>last_id</code> đã thấy. Mất kết nối 3 giây, kết nối lại kèm{' '}
            <code>last_id</code>: gateway <code>XRANGE feed:final (last_id +</code> lấy đúng 6 lô bị lỡ, gửi trước, rồi nối vào luồng trực tiếp.
          </p>
          <p>
            Lô có thể tới hai lần (một từ XRANGE, một từ pub/sub) nên client <b>bỏ lô có id ≤ last_id</b>. Mất kết nối quá 2 phút (ra ngoài ring
            buffer): không cố tải lại, chỉ hiện lô mới nhất. Bình luận cũ 2 phút không còn ý nghĩa với người xem trực tiếp.
          </p>
        </>
      ),
      code: 'live:@resume,@seq',
      log: [log.net('reconnect c:88123 last_id=…121-0'), log.app('XRANGE feed:final (…121-0 + → 6 batches')],
    },
    () => {
      s.view = 'resume';
      s.resume = 2;
      st('Một id: thứ tự, resume, và chống trùng', 'ok');
    },
  );

  /* ================= 6. Sự cố ================= */
  const resetArch = () => {
    s.view = 'arch';
    s.bad = [];
    s.pills = {
      viewers: [{ text: k(E.viewers), tone: 'app' }],
      writers: [{ text: `${fmt(E.commentsIn)}/s`, tone: 'app' }],
      gw: [{ text: `${E.nodes} node · 3 AZ`, tone: 'net' }, { text: 'hàng gửi ≤ 8 lô', tone: 'ok' }],
      api: [{ text: '1 / 2 s / người', tone: 'kernel' }],
      kafka: [{ text: 'key = phòng', tone: 'dns' }],
      agg: [{ text: `${E.perBatch} bình luận/lô`, tone: 'kernel' }],
      pubsub: [{ text: `${fmt(pubRate)} tin/s`, tone: fanout === 'raw' ? 'danger' : 'dns' }],
      store: [{ text: '240 lô · 2 phút', tone: 'ok' }],
      mod: [{ text: 'shadow-ban', tone: 'danger' }],
    };
  };
  if (incident === 'none') {
    step(
      {
        title: 'Sự cố: chọn một kịch bản trong Inputs',
        note: (
          <p>
            Có ba kịch bản: <b>một gateway chết</b> ({k(E.perNode)} người kết nối lại), <b>phòng nóng</b> ở tầng pub/sub và ingest khi lên 10 triệu người,
            và <b>reconnect storm</b> cả triệu kết nối. Chọn trong Inputs → "Sự cố".
          </p>
        ),
        log: log.app('incident = none'),
      },
      () => {
        s.phase = 5;
        resetArch();
        st('Hệ thống ổn định. Thử bật một sự cố', 'muted');
      },
    );
  }
  if (incident === 'gw') {
    step(
      {
        title: `Sự cố: gw-17 chết, ${k(E.perNode)} kết nối rơi cùng lúc`,
        note: (
          <>
            <p>
              Phút 90+2, node gw-17 bị host lỗi phần cứng. {fmt(E.perNode)} kết nối TCP đứt. Load balancer phát hiện qua health check sau ~5 giây và bỏ
              node khỏi nhóm.
            </p>
            <p>Nếu mọi client kết nối lại <b>ngay lập tức</b>: {k(E.perNode)} TLS handshake trong cùng một giây, dồn vào vài node đầu tiên LB chọn.</p>
          </>
        ),
        log: [log.warn('gw-17: host failure'), log.warn(`${fmt(E.perNode)} websockets closed (1006)`)],
      },
      () => {
        s.phase = 5;
        resetArch();
        s.bad = ['gw'];
        s.hl = ['viewers', 'gw'];
        s.pills.gw = [{ text: 'gw-17 chết', tone: 'danger' }, { text: `${k(E.perNode)} rơi`, tone: 'danger' }];
        met(['Kết nối rơi', fmt(E.perNode), 'danger'], ['Node còn lại', String(E.nodes - 1), 'kernel'], ['Người xem khác', 'không ảnh hưởng', 'ok']);
        st(`${k(E.perNode)} người cùng muốn kết nối lại`, 'danger');
      },
    );
    step(
      {
        title: 'Kết nối lại có jitter: rải đều trong 5 giây',
        note: (
          <>
            <p>
              Client dùng backoff <b>full jitter</b>: chờ ngẫu nhiên trong [0; 0,5 s × 2^lần], tối đa 30 s. {k(E.perNode)} kết nối trải ra ~5 giây: ~
              {fmt(E.perNode / 5)} handshake/giây trên {E.nodes - 1} node, mỗi node thêm ~{fmt(E.perNode / (E.nodes - 1))} kết nối. Không ai nhận ra.
            </p>
            <p>TLS session resumption (session ticket) làm handshake lại rẻ hơn ~5 lần so với handshake đầy đủ.</p>
          </>
        ),
        code: cp('client:'),
        log: log.ok(`reconnect spread over 5s: ~${fmt(E.perNode / 5)}/s, +${fmt(E.perNode / (E.nodes - 1))} conns per node`),
      },
      () => {
        s.bad = [];
        s.hl = ['viewers', 'gw'];
        s.pills.gw = [{ text: `${E.nodes - 1} node`, tone: 'net' }, { text: `+${fmt(E.perNode / (E.nodes - 1))}/node`, tone: 'ok' }];
        met(['Handshake/giây', `~${fmt(E.perNode / 5)}`, 'ok'], ['Kết nối/node', `~${fmt(E.viewers / (E.nodes - 1))}`, 'ok'], ['Lỗi 503', '0', 'ok']);
        st('Jitter biến một cú đấm thành một làn sóng nhỏ', 'ok');
      },
    );
    step(
      {
        title: 'Resume theo id: không mất, không trùng lô nào',
        note: (
          <>
            <p>
              Mỗi client gửi <code>last_id</code> khi kết nối lại. Gateway mới <code>XRANGE</code> lấy các lô bị lỡ (trung bình ~3 giây = 6 lô) rồi nối vào
              luồng trực tiếp. Client bỏ lô trùng theo id.
            </p>
            <p>Người xem chỉ thấy luồng bình luận khựng 2–3 giây, rồi "chạy nhanh" bù lại. Không ai mất bình luận của BLV.</p>
          </>
        ),
        code: 'live:@resume',
        log: log.ok(`${fmt(E.perNode)} resumed, avg 6 batches replayed, 0 gaps`),
      },
      () => {
        s.hl = ['gw', 'store'];
        go('gw', 'p-xr', ['XRANGE', '(last_id +'], '6 lô bị lỡ');
        met(['Kết nối đã phục hồi', fmt(E.perNode), 'ok'], ['Lô bị mất', '0', 'ok'], ['Thời gian khựng', '~3 s', 'kernel']);
        st('Gateway stateless + con trỏ ở client = node chết không mất gì', 'ok');
      },
    );
  }
  if (incident === 'hot') {
    step(
      {
        title: 'Sự cố: lên 10 triệu người, phòng trở thành điểm nóng',
        note: (
          <>
            <p>
              Trận chung kết phát lại trên nhiều nền tảng, người xem tăng lên 10 triệu. Bình luận vào {fmt(E.commentsIn * 10)}/s, thả tim{' '}
              {k(E.reactionsIn * 10)}/s. Tất cả cùng một phòng, tức <b>một partition Kafka, một aggregator, một kênh pub/sub</b>.
            </p>
            <p>
              Aggregator chạy lọc trùng + chấm điểm cho từng bình luận: 50.000/s vượt một CPU. Lag tăng, lô ra trễ 8 giây.{' '}
              {fanout === 'raw' ? `Kênh pub/sub phát thô ${fmt(E.pubRaw * 10)} tin/s: shard Redis đứng.` : 'Pub/sub vẫn ổn nhờ gộp trước.'}
            </p>
          </>
        ),
        log: [log.warn('consumer lag room:final 40k msgs (8s)'), log.warn(fanout === 'raw' ? 'redis shard-3 CPU 100% (pubsub)' : 'aggregator CPU 100%')],
      },
      () => {
        s.phase = 5;
        resetArch();
        s.bad = fanout === 'raw' ? ['agg', 'kafka', 'pubsub'] : ['agg', 'kafka'];
        s.hl = ['kafka', 'agg'];
        s.pills.agg = [{ text: 'CPU 100%', tone: 'danger' }, { text: 'trễ 8 s', tone: 'danger' }];
        met(['Bình luận vào', `${fmt(E.commentsIn * 10)}/s`, 'danger'], ['Lag aggregator', '8 s', 'danger'], ['Gửi → hiện p95', '9,4 s', 'danger']);
        st('Một phòng = một người ghi: bị chặn bởi một CPU', 'danger');
      },
    );
    step(
      {
        title: 'Gộp hai tầng: lọc và đếm song song, chọn cuối cùng ở một chỗ',
        note: (
          <>
            <p>
              Tách aggregator làm hai tầng. Tầng 1: topic <code>comments</code> partition theo <b>hash(user)</b>, 16 worker song song lọc trùng, chấm
              điểm, đếm tim, và mỗi 500 ms gửi lên <b>top 5 + bộ đếm</b> của mình. Tầng 2: aggregator phòng chỉ nhận 16 × 2 = 32 tin/s, chọn 5 cuối cùng.
            </p>
            <p>Thứ tự vẫn do một chỗ quyết định (tầng 2 gán id), nhưng việc nặng được chia 16. Giống combiner trong MapReduce.</p>
          </>
        ),
        code: 'live:@sample,@count',
        log: log.ok('tier-1: 16 workers × 3.1k/s; tier-2: 32 msgs/s; lag 8s → 0.3s'),
      },
      () => {
        s.bad = fanout === 'raw' ? ['pubsub'] : [];
        s.hl = ['kafka', 'agg'];
        s.pills.agg = [{ text: 'tầng 1: 16 worker', tone: 'ok' }, { text: 'tầng 2: 32 tin/s', tone: 'ok' }];
        met(['Lag aggregator', '0,3 s', 'ok'], ['Tin vào tầng 2', '32/s', 'ok'], ['Gửi → hiện p95', '1,3 s', 'ok']);
        st('Việc nặng song song, quyết định cuối ở một chỗ', 'ok');
      },
    );
    step(
      {
        title: 'Pub/sub: gộp trước + tầng relay, tách phòng nóng ra cụm riêng',
        note: (
          <>
            <p>
              {fanout === 'raw'
                ? `Phát thô là thứ phải bỏ đầu tiên: chuyển sang publish lô (${fmt(E.pubAgg * 10)} tin/s thay vì ${fmt(E.pubRaw * 10)}). `
                : `Pub/sub đã gộp trước nên chỉ ${fmt(E.pubAgg * 10)} tin/s. `}
              Thêm tầng relay (16 relay × 30 gateway) để không node nào giữ {E.nodes * 10} subscriber.
            </p>
            <p>
              Phòng "siêu nóng" (top 10 phòng) được đặt lên <b>cụm pub/sub riêng</b>, không chung shard với hàng nghìn phòng nhỏ, để phòng nóng không làm
              chậm phòng bình thường (noisy neighbor).
            </p>
          </>
        ),
        code: cp('redis:'),
        log: log.ok(`pubsub ${fmt(E.pubAgg * 10)}/s via 16 relays; hot rooms on dedicated cluster`),
      },
      () => {
        s.bad = [];
        s.hl = ['agg', 'pubsub', 'gw'];
        s.pills.pubsub = [{ text: '16 relay', tone: 'ok' }, { text: 'cụm riêng', tone: 'ok' }];
        met(['Pub/sub ra', `${fmt(E.pubAgg * 10)} tin/s`, 'ok'], ['Subscriber/node', '~30', 'ok'], ['Phòng nhỏ bị ảnh hưởng', 'không', 'ok']);
        st('Phòng nóng: chia việc nặng, gộp trước, cây fan-out, cách ly', 'ok');
      },
    );
  }
  if (incident === 'storm') {
    step(
      {
        title: 'Sự cố: deploy lỗi ở load balancer, 1 triệu kết nối đứt cùng lúc',
        note: (
          <>
            <p>
              Một thay đổi cấu hình LB làm rơi mọi kết nối WebSocket. App cũ thử lại <b>mỗi 1 giây, không jitter</b>. Mỗi giây {k(E.viewers)} handshake
              TLS + {k(E.viewers)} lần kiểm token tới auth service.
            </p>
            <p>
              Auth service quá tải, trả lỗi; client thấy lỗi lại thử tiếp: tải không giảm mà tăng. Đây là <b>reconnect storm</b>, cùng họ với retry storm.
            </p>
          </>
        ),
        log: [log.warn(`${fmt(E.viewers)} conns closed`), log.warn(`handshakes ${k(E.viewers)}/s, auth p99 12s, 503`)],
      },
      () => {
        s.phase = 5;
        resetArch();
        s.bad = ['gw', 'viewers'];
        s.hl = ['viewers', 'gw'];
        s.pills.gw = [{ text: `${k(E.viewers)} handshake/s`, tone: 'danger' }, { text: 'CPU 100%', tone: 'danger' }];
        met(['Handshake/giây', k(E.viewers), 'danger'], ['Kiểm token/giây', k(E.viewers), 'danger'], ['Kết nối thành công', '3%', 'danger']);
        st('Mọi người thử lại cùng nhịp: không ai vào được', 'danger');
      },
    );
    step(
      {
        title: 'Phía server: nhận kết nối có nhịp, JWT kiểm tại chỗ',
        note: (
          <>
            <p>
              Mỗi gateway chỉ <b>nhận ~2.000 kết nối mới/giây</b>; quá thì đóng với mã 1013 "try again later" kèm thời gian chờ gợi ý. JWT được kiểm{' '}
              <b>tại gateway</b> bằng khoá công khai: không gọi auth service, nên auth không còn là điểm nghẽn.
            </p>
            <p>
              {E.nodes} node × 2.000 = {fmt(E.nodes * 2000)} kết nối/giây: cả triệu người vào lại trong ~{Math.ceil(E.viewers / (E.nodes * 2000))} giây,
              thay vì không ai vào được.
            </p>
          </>
        ),
        code: cp('gateway:'),
        log: log.ok(`admission ${fmt(E.nodes * 2000)}/s, close 1013 + retry hint; JWT verified locally`),
      },
      () => {
        s.bad = [];
        s.hl = ['gw'];
        s.pills.gw = [{ text: '≤ 2.000 mới/s/node', tone: 'ok' }, { text: 'JWT tại chỗ', tone: 'ok' }];
        met(['Nhận kết nối', `${fmt(E.nodes * 2000)}/s`, 'ok'], ['Auth service', 'không bị gọi', 'ok'], ['Vào lại hết sau', `~${Math.ceil(E.viewers / (E.nodes * 2000))} s`, 'kernel']);
        st('Server tự bảo vệ: nhận có nhịp, bảo client chờ', 'ok');
      },
    );
    step(
      {
        title: 'Phía client: full jitter, nghe gợi ý của server, resume theo id',
        note: (
          <>
            <p>
              Bản app mới: backoff full jitter (base 0,5 s, trần 30 s), tôn trọng thời gian chờ server gợi ý, và resume bằng <code>last_id</code>. Người
              mất kết nối dưới 2 phút không mất lô nào.
            </p>
            <p>
              Bài học vận hành: deploy LB/gateway phải <b>drain dần</b> (đóng kết nối từ từ trong 10 phút), không bao giờ cắt cả triệu kết nối một lúc.
              Và luôn giữ được khả năng ép app cũ cập nhật.
            </p>
          </>
        ),
        code: 'live:@resume',
        log: log.ok('99% reconnected in 14s, 0 gaps for <2min disconnects'),
      },
      () => {
        s.hl = ['viewers', 'gw', 'store'];
        met(['Kết nối lại 99%', '14 s', 'ok'], ['Lô bị mất', '0', 'ok'], ['Deploy sau này', 'drain 10 phút', 'kernel']);
        st('Storm được chặn ở cả hai đầu: client chờ ngẫu nhiên, server nhận có nhịp', 'ok');
      },
    );
  }

  /* ================= 7. Chi phí ================= */
  step(
    {
      title: `Chi phí một buổi 2 giờ: ~${usd(E.costTotal)}, phần lớn là egress`,
      note: (
        <>
          <p>
            Egress {E.egressTB.toFixed(1)} TB ({usd(E.costEgress)}) chiếm phần lớn. Máy chủ gateway chỉ {usd(E.costGw)}. Vì vậy mọi byte trong lô đều đáng
            tối ưu: nén permessage-deflate, mã hoá nhị phân (protobuf) thay JSON, bỏ trường thừa.
          </p>
          <p>
            Fan-out thô sẽ tốn {fmt(E.naiveEgressPB)} PB egress, ~{usd(E.costNaive)} cho một buổi, nếu mạng chở nổi. Lấy mẫu không chỉ để người xem đọc
            được, mà còn để công ty trả được hoá đơn.
          </p>
        </>
      ),
      log: log.app(`cost/stream ≈ ${usd(E.costTotal)} (egress ${usd(E.costEgress)})`),
    },
    () => {
      s.phase = 6;
      s.view = 'cost';
      s.cost = 0;
      st('Tối ưu byte gửi đi, vì byte nhân với một triệu', 'app');
    },
  );
  step(
    {
      title: 'Bảng đánh đổi',
      note: (
        <>
          <p>
            Lấy mẫu làm bình luận của đa số không bao giờ được thấy. Đóng lô 500 ms thêm tối đa 500 ms độ trễ. Bỏ lô cũ với client chậm làm họ thấy luồng
            "nhảy cóc". Một aggregator mỗi phòng là một điểm nghẽn có chủ đích, đổi lấy thứ tự nhất quán.
          </p>
          <p>Mỗi đánh đổi đều có lý do sản phẩm. Nói ra trước khi người phỏng vấn hỏi.</p>
        </>
      ),
      log: log.app('trade-offs: sampling, batching delay, drop-oldest, single writer per room'),
    },
    () => {
      s.cost = 1;
    },
  );

  /* ================= 8. Phỏng vấn ================= */
  step(
    {
      title: 'Nếu phỏng vấn: 6 ý cần nói',
      note: (
        <>
          <p>
            Thứ tự: con số (5 tỉ tin/s là không thể) → giảm trước khi nhân → fan-out theo tầng → buffer giới hạn → thứ tự + resume bằng id → sự cố
            (gateway chết, phòng nóng, storm) → chi phí egress.
          </p>
          <p>Câu hỏi đào sâu hay gặp: "làm sao mod xoá một bình luận đã gửi đi?" (gửi lệnh xoá theo id trong lô tiếp theo, client tự ẩn).</p>
        </>
      ),
      log: log.app('talking points ready'),
    },
    () => {
      s.phase = 7;
      s.view = 'talk';
      s.talk = 6;
      st('Con số + đánh đổi + sự cố = câu trả lời Senior', 'ok');
    },
  );
  step(
    {
      title: 'Tổng kết: thử đổi Inputs',
      note: (
        <>
          <p>
            Bạn vừa xem: fan-out <b>{FAN_LABEL[fanout]}</b>, chọn bình luận <b>{SAMPLE_LABEL[sample]}</b>, sự cố{' '}
            <b>{incident === 'none' ? 'không có' : incident === 'gw' ? 'gateway chết' : incident === 'hot' ? 'phòng nóng' : 'reconnect storm'}</b>.
          </p>
          <p>Thử: "Gửi tất cả" để thấy vì sao phải lấy mẫu; "phát thô" + "phòng nóng" để thấy pub/sub gãy; "reconnect storm" để thấy jitter cứu thế nào.</p>
        </>
      ),
      log: log.ok('done'),
    },
    () => {
      resetArch();
      s.hl = ['agg', 'pubsub', 'gw'];
      met(['Người xem', k(E.viewers), 'app'], ['Bình luận hiện/người', `${E.shownPerSec}/s`, 'ok'], ['Egress', `${E.egressGbps.toFixed(1)} Gbps`, 'net']);
      st('5.000 vào, 10 ra, nhân theo tầng tới 1 triệu người', 'ok');
    },
  );

  return r.frames;
}

/* ================= Hiển thị ================= */

const G: Record<N, [number, number, number, number]> = {
  viewers: [10, 60, 110, 130],
  writers: [10, 300, 110, 110],
  gw: [135, 60, 150, 150],
  api: [135, 300, 150, 110],
  pubsub: [300, 60, 145, 110],
  kafka: [300, 300, 145, 110],
  agg: [460, 60, 155, 140],
  store: [460, 215, 155, 105],
  mod: [460, 335, 155, 75],
};
const AT: Record<N, [number, number]> = {
  viewers: [65, 205],
  writers: [65, 425],
  gw: [210, 228],
  api: [210, 425],
  pubsub: [372, 185],
  kafka: [372, 425],
  agg: [537, 208],
  store: [537, 330],
  mod: [537, 425],
};
const WIRES: [N, N, [number, number], [number, number], Tone][] = [
  ['gw', 'viewers', [135, 125], [120, 125], 'net'],
  ['writers', 'api', [120, 355], [135, 355], 'app'],
  ['api', 'kafka', [285, 355], [300, 355], 'dns'],
  ['kafka', 'agg', [448, 300], [462, 170], 'kernel'],
  ['agg', 'pubsub', [460, 115], [445, 115], 'dns'],
  ['pubsub', 'gw', [300, 115], [285, 115], 'net'],
  ['agg', 'store', [537, 200], [537, 215], 'ok'],
  ['kafka', 'mod', [445, 380], [460, 380], 'danger'],
];

function clampX(x: number, layers: PacketLayer[], caption?: string) {
  const w = Math.max(layers.reduce((a, l) => a + textWidth(typeof l === 'string' ? l : l.text) + 12, 0) + 6, caption ? textWidth(caption) + 12 : 0);
  return Math.min(Math.max(x, w / 2 + 6), 954 - w / 2);
}

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5 };
const th: CSSProperties = { textAlign: 'left', padding: '3px 7px', color: 'var(--muted)', fontWeight: 400 };
const td: CSSProperties = { padding: '4px 7px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };

function PhaseBar({ phase }: { phase: number }) {
  return (
    <Html x={10} y={6} w={940} h={36}>
      <div style={{ display: 'flex', gap: 5, alignItems: 'center', whiteSpace: 'nowrap' }}>
        {PHASES.map((ph, i) => {
          const done = i < phase;
          const now = i === phase;
          return (
            <span
              key={ph}
              style={{
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: 13.5,
                border: `1.5px solid ${now ? 'var(--c-dns)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                background: now ? 'var(--c-dns)' : 'transparent',
                color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
              }}
            >
              {done ? '✓ ' : ''}
              {i + 1}. {ph}
            </span>
          );
        })}
      </div>
    </Html>
  );
}

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế bình luận trực tiếp cho một buổi livestream có 1 triệu người xem cùng lúc. Lúc cao điểm có 5.000 bình luận mỗi giây.
          Người xem phải thấy bình luận gần như ngay lập tức."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.15fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Xem bình luận thời gian thực</li>
              <li>Gửi bình luận, thả tim</li>
              <li>BLV / mod / VIP luôn hiện</li>
              <li>Bộ đếm "❤ +18k", "GOAL ×1,2k"</li>
              <li>Mod xoá, chặn; xem lại</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng (SLO)</b>
            <ul style={ul}>
              <li>Gửi → hiện p95 &lt; 2 s</li>
              <li>≤ 10 bình luận/s mỗi người xem</li>
              <li>Bình luận ưu tiên: 100%</li>
              <li>Thứ tự nhất quán trong phòng</li>
              <li>Kết nối lại: không mất, không trùng</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Luồng video</li>
              <li>Quà tặng trả tiền</li>
              <li>Dịch tự động</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Nên hỏi lại:</b> mọi người có cần thấy mọi bình luận không? (không!) bao nhiêu phòng cùng lúc, phòng lớn nhất bao nhiêu người? có cần cá
          nhân hoá (ưu tiên bình luận bạn bè)? giữ bình luận bao lâu để xem lại? client chủ yếu là điện thoại 4G?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 1 triệu người xem · 25 KB RAM/kết nối · 5.000 bình luận/s × 150 B · lô 500 ms ≤ 5 bình luận, ~600 B
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 100 }}>Đại lượng</th>
              <th style={{ ...th, width: 220 }}>Phép tính</th>
              <th style={{ ...th, width: 150 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr key={row.what} style={{ opacity: i < n ? 1 : 0.15 }}>
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 12 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700 }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function Bar({ label, v, max, tone, text, lw = 108 }: { label: string; v: number; max: number; tone: Tone; text: string; lw?: number }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `${lw}px 1fr`, gap: 8, alignItems: 'center', margin: '3px 0' }}>
      <span style={{ fontSize: 13.5 }}>{label}</span>
      <div style={{ position: 'relative', height: 20, borderRadius: 6, background: 'var(--panel-2)' }}>
        <div style={{ width: `${Math.max(1, Math.min(100, (v / max) * 100))}%`, height: '100%', borderRadius: 6, background: `var(--c-${tone})`, opacity: 0.75 }} />
        <span style={{ position: 'absolute', left: 6, top: 1, ...mono, fontWeight: 700 }}>{text}</span>
      </div>
    </div>
  );
}

function NaiveView({ n }: { n: number }) {
  const bad = n >= 1;
  return (
    <>
      <Wire from={[150, 330]} to={[190, 330]} tone="app" arrow="end" />
      <Wire from={[310, 280]} to={[310, 240]} tone={bad ? 'danger' : 'dns'} arrow="end" active={bad} />
      <Wire from={[190, 140]} to={[150, 140]} tone={bad ? 'danger' : 'net'} arrow="end" active={bad} />
      <Box x={20} y={80} w={130} h={120} title="1 triệu người" sub="điện thoại, 4G" tone={bad ? 'danger' : 'app'} active={bad}>
        {n >= 1 && <Pill x={10} y={52} text="UI đứng hình" tone="danger" />}
        {n >= 1 && <Pill x={10} y={78} text="5.000 dòng/s" tone="danger" />}
      </Box>
      <Box x={20} y={280} w={130} h={100} title="Người viết" sub="5.000/s" tone="app" />
      <Box x={190} y={280} w={240} h={100} title="Comment API" sub="INSERT + PUBLISH mỗi bình luận" tone="app" />
      <Box x={190} y={60} w={240} h={180} title={`WS server × ${E.nodes}`} sub="mỗi tin → send() cho mọi kết nối" tone={bad ? 'danger' : 'net'} active={bad}>
        {n >= 1 && <Pill x={10} y={52} text={`${k(E.commentsIn * E.perNode)} send/s/node`} tone="danger" />}
        {n >= 1 && <Pill x={10} y={78} text="CPU 100%" tone="danger" />}
        {n >= 2 && <Pill x={10} y={104} text={`buffer +${E.bufGrowGBs.toFixed(1)} GB/s`} tone="danger" />}
        {n >= 2 && <Pill x={10} y={130} text="OOM → sập dây chuyền" tone="danger" solid />}
      </Box>
      <Html x={460} y={52} w={485} h={408}>
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={card(bad ? 'danger' : 'muted')}>
            <b>Tin nhắn gửi đi mỗi giây</b>
            <Bar label="Đọc được" v={E.readable * E.viewers} max={E.naiveMsgs} tone="ok" text={k(E.readable * E.viewers)} />
            <Bar label="Ngây thơ" v={n >= 1 ? E.naiveMsgs : 0} max={E.naiveMsgs} tone="danger" text={n >= 1 ? k(E.naiveMsgs) : '…'} />
            <div style={{ fontSize: 13, color: 'var(--muted)' }}>thang đo tuyến tính: thanh "đọc được" gần như không thấy</div>
          </div>
          <div style={card(n >= 2 ? 'danger' : 'muted', n >= 2)}>
            <b>Một client chậm</b>
            <div style={{ fontSize: 14 }}>
              Server đẩy {fmt(E.naivePushKBs)} KB/s · client 4G nhận {E.slowKBs} KB/s · phần dư nằm trong buffer, không có trần.
            </div>
          </div>
          <div style={card(n >= 3 ? 'ok' : 'muted', n >= 3)}>
            <b>Bài học</b>
            <div style={{ fontSize: 14 }}>Giảm trước khi nhân · fan-out theo tầng · hàng gửi có giới hạn.</div>
          </div>
        </div>
      </Html>
    </>
  );
}

const WHO_TONE: Record<Who, Tone> = { streamer: 'dns', mod: 'kernel', vip: 'kernel', user: 'app', spam: 'danger', dup: 'muted' };
const WHO_LABEL: Record<Who, string> = { streamer: 'BLV', mod: 'mod', vip: 'VIP', user: '', spam: 'spam', dup: 'trùng' };

function SampleView({ sample, dive }: { sample: Sample; dive: number }) {
  const pk = picked(sample);
  const tag = (w: Who) =>
    WHO_LABEL[w] ? (
      <span style={{ ...mono, fontSize: 10.5, padding: '0 5px', borderRadius: 5, border: `1px solid var(--c-${WHO_TONE[w]})`, color: `var(--c-${WHO_TONE[w]})`, marginRight: 4 }}>
        {WHO_LABEL[w]}
      </span>
    ) : null;
  const sel = STREAM.filter((c) => pk.includes(c.id));
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.05fr 1fr', gap: 12 }}>
        <div style={card('muted')}>
          <b>Vào trong 500 ms (mẫu 12 / ~2.500)</b>
          {STREAM.map((c) => {
            const on = pk.includes(c.id);
            const blocked = c.who === 'spam' && sample === 'smart';
            return (
              <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, opacity: on ? 1 : 0.45, whiteSpace: 'nowrap', overflow: 'hidden' }}>
                <span style={{ width: 14, color: on ? 'var(--c-ok)' : 'var(--muted)' }}>{on ? '✓' : '·'}</span>
                {tag(c.who)}
                <b style={{ fontWeight: 600 }}>{c.name}:</b>
                <span style={{ textDecoration: blocked ? 'line-through' : undefined }}>{c.text}</span>
              </div>
            );
          })}
        </div>
        <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <div style={card(sample === 'smart' ? 'ok' : 'danger')}>
            <b>Người xem thấy ({SAMPLE_LABEL[sample]})</b>
            {sample === 'all' ? (
              <div style={{ fontSize: 14 }}>
                Cả ~2.500 bình luận trong 500 ms, ~375 KB/lô.
                <br />
                Egress: <b style={{ color: 'var(--c-danger)' }}>{fmt(E.naiveTbps)} Tbps</b>. Điện thoại đứng hình.
              </div>
            ) : (
              sel.map((c) => (
                <div key={c.id} style={{ fontSize: 13.5, whiteSpace: 'nowrap', overflow: 'hidden' }}>
                  {tag(c.who)}
                  <b style={{ fontWeight: 600 }}>{c.name}:</b> {c.text}
                </div>
              ))
            )}
          </div>
          <div style={card('danger', dive >= 1 || sample === 'smart')}>
            <b>Bộ đếm trong lô</b>
            <div style={{ display: 'flex', gap: 14, fontSize: 18, marginTop: 2 }}>
              <span>❤ +18k</span>
              <span>GOAL ×1,2k</span>
              <span>VAR? ×402</span>
            </div>
            <div style={{ fontSize: 13, color: 'var(--muted)' }}>"GOAL", "goallll", "GOAL!!!" gộp thành một con số.</div>
          </div>
        </div>
      </div>
    </Html>
  );
}

function TopoView({ fanout, scale10 }: { fanout: Fanout; scale10: boolean }) {
  const mult = scale10 ? 10 : 1;
  const gws = E.nodes * mult;
  const tiers: [string, string, string][] = [
    ['Bình luận vào', `${fmt(E.commentsIn * mult)}/s`, 'Kafka, 1 partition/phòng'],
    ['Aggregator phòng', fanout === 'agg' ? `→ ${E.batchesPerSec} lô/s` : '→ bỏ qua (phát thô)', fanout === 'agg' ? 'lọc, chọn, đếm' : ''],
    ['Pub/sub', `${fmt((fanout === 'agg' ? E.pubAgg : E.pubRaw) * mult)} tin/s`, `${gws} subscriber${scale10 ? ' (cần relay)' : ''}`],
    ...(scale10 ? ([['Relay ×16', `~${Math.round(gws / 16)} gateway/relay`, 'tầng nhân thêm']] as [string, string, string][]) : []),
    ['Gateway', `${gws} node × ~${k(E.perNode)}`, fanout === 'agg' ? 'phát nguyên lô' : 'tự lấy mẫu → mỗi node một khác'],
    ['Người xem', `${k(E.viewers * mult)} × ${E.batchesPerSec} lô/s`, `${(E.egressGbps * mult).toFixed(0)} Gbps egress`],
  ];
  const pub = (f: Fanout) => (f === 'agg' ? E.pubAgg : E.pubRaw) * mult;
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 12 }}>
        <div style={card('net')}>
          <b>Cây fan-out ({scale10 ? '10 triệu' : '1 triệu'} người xem)</b>
          {tiers.map(([a, b, c], i) => (
            <div key={a} style={{ marginTop: 4 }}>
              {i > 0 && <div style={{ textAlign: 'center', color: 'var(--muted)', lineHeight: 1 }}>↓</div>}
              <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: 6, padding: '2px 8px', border: '1.5px solid var(--line-2)', borderRadius: 8 }}>
                <b style={{ fontWeight: 600 }}>{a}</b>
                <span>
                  <span style={{ ...mono, fontWeight: 700 }}>{b}</span> <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>{c}</span>
                </span>
              </div>
            </div>
          ))}
        </div>
        <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <div style={card('dns')}>
            <b>Pub/sub phải phát (tin/s, một kênh)</b>
            <Bar label="Gộp trước" v={pub('agg')} max={pub('raw')} tone="ok" text={fmt(pub('agg'))} lw={80} />
            <Bar label="Phát thô" v={pub('raw')} max={pub('raw')} tone={pub('raw') > 500_000 ? 'danger' : 'kernel'} text={fmt(pub('raw'))} lw={80} />
            <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>một shard Redis pub/sub: ~1 triệu tin/s là trần</div>
          </div>
          <div style={{ ...card('muted'), fontSize: 13.5 }}>
            <b>Gộp trước:</b> mọi người cùng lô, resume và xoá theo id dễ.
            <br />
            <b>Phát thô:</b> cá nhân hoá được ở gateway, nhưng pub/sub nóng gấp {fmt(E.pubRaw / E.pubAgg)} lần.
          </div>
        </div>
      </div>
    </Html>
  );
}

function ResumeView() {
  const ids = [118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128];
  const lost = [122, 123, 124, 125, 126, 127];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('ok')}>
          <b>Redis Stream feed:final (240 lô gần nhất, mỗi lô một id tăng dần)</b>
          <div style={{ display: 'flex', gap: 5, marginTop: 6, flexWrap: 'wrap' }}>
            {ids.map((i) => {
              const l = lost.includes(i);
              return (
                <div
                  key={i}
                  style={{
                    ...mono,
                    padding: '6px 6px',
                    borderRadius: 7,
                    border: `1.5px solid var(--c-${l ? 'kernel' : i === 121 ? 'dns' : 'ok'})`,
                    background: l ? 'color-mix(in srgb, var(--c-kernel) 16%, transparent)' : 'transparent',
                    minWidth: 66,
                    textAlign: 'center',
                  }}
                >
                  …{i}-0
                  <div style={{ fontSize: 10, color: 'var(--muted)' }}>{i === 121 ? 'last_id' : l ? 'bị lỡ' : i > 127 ? 'trực tiếp' : 'đã thấy'}</div>
                </div>
              );
            })}
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div style={card('kernel')}>
            <b>Kết nối lại</b>
            {[
              ['t=0', 'mất kết nối sau lô …121-0'],
              ['t=3 s', 'WSS /rooms/final?last_id=…121-0'],
              ['', 'XRANGE feed:final (…121-0 + → 6 lô'],
              ['', 'gửi 6 lô bù, rồi nối luồng trực tiếp'],
              ['', 'lô …127-0 tới hai lần → client bỏ bản trùng'],
            ].map(([t, x], i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '46px 1fr', gap: 4, ...mono, marginTop: 3 }}>
                <span style={{ color: 'var(--muted)' }}>{t}</span>
                <span>{x}</span>
              </div>
            ))}
          </div>
          <div style={card('dns')}>
            <b>Vì sao một id là đủ</b>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 14 }}>
              <li>Một aggregator mỗi phòng gán id → một thứ tự duy nhất</li>
              <li>Client bỏ lô có id ≤ last_id → không trùng</li>
              <li>Ngoài 2 phút → chỉ lấy lô mới nhất, không tải lại lịch sử</li>
              <li>Mod xoá bình luận: gửi "xoá id X" trong lô sau</li>
            </ul>
          </div>
        </div>
      </div>
    </Html>
  );
}

const COST_ROWS: [string, string, number][] = [
  ['Egress', `${E.egressTB.toFixed(1)} TB × $0,05/GB`, E.costEgress],
  ['Gateway', `${E.nodes} node × ${E.hours} h`, E.costGw],
  ['Redis (stream, pub/sub)', `6 node × ${E.hours} h`, E.costRedis],
  ['Kafka', `managed × ${E.hours} h`, E.costKafka],
  ['Cassandra', `3 node × ${E.hours} h`, E.costStore],
];
const TRADE: [string, string, string][] = [
  ['Lấy mẫu', 'Đọc được, egress nhỏ', 'Đa số bình luận không ai thấy'],
  ['Lô 500 ms', 'Ít khung, nén tốt', 'Thêm tối đa 500 ms độ trễ'],
  ['Bỏ lô cũ', 'RAM có trần, không OOM', 'Client chậm thấy "nhảy cóc"'],
  ['1 aggregator/phòng', 'Thứ tự nhất quán, resume dễ', 'Điểm nghẽn: cần gộp 2 tầng khi lớn'],
  ['Gộp trước publish', 'Pub/sub nhẹ ×2.500', 'Khó cá nhân hoá theo người xem'],
  ['JWT kiểm tại gateway', 'Storm không kéo sập auth', 'Thu hồi token chậm (chờ hết hạn)'],
];

function CostView({ n }: { n: number }) {
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '0.85fr 1.15fr', gap: 12 }}>
        <div style={card('ok')}>
          <b>Chi phí một buổi {E.hours} giờ (USD)</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
            <tbody>
              {COST_ROWS.map(([a, b, c]) => (
                <tr key={a}>
                  <td style={td}>{a}</td>
                  <td style={{ ...td, ...mono, fontSize: 11 }}>{b}</td>
                  <td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>{usd(c)}</td>
                </tr>
              ))}
              <tr>
                <td style={{ ...td, fontWeight: 700 }}>Tổng</td>
                <td style={td} />
                <td style={{ ...td, textAlign: 'right', fontWeight: 700, color: 'var(--c-ok)' }}>{usd(E.costTotal)}</td>
              </tr>
            </tbody>
          </table>
          <div style={{ fontSize: 13.5, marginTop: 6, color: 'var(--c-danger)' }}>
            Fan-out thô: {fmt(E.naiveEgressPB)} PB egress ≈ {usd(E.costNaive)} mỗi buổi.
          </div>
        </div>
        <div style={card('dns', n >= 1)}>
          <b>Đánh đổi</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
            <thead>
              <tr>
                <th style={th}>Quyết định</th>
                <th style={th}>Được</th>
                <th style={th}>Mất</th>
              </tr>
            </thead>
            <tbody>
              {TRADE.map(([a, b, c]) => (
                <tr key={a}>
                  <td style={{ ...td, fontWeight: 700 }}>{a}</td>
                  <td style={td}>{b}</td>
                  <td style={td}>{c}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Html>
  );
}

const TALK: [string, string][] = [
  ['Con số trước', `${fmt(E.commentsIn)} × ${k(E.viewers)} = ${k(E.naiveMsgs)} tin/s: không thể. Người đọc ~${E.readable}/s.`],
  ['Giảm trước khi nhân', 'Một aggregator mỗi phòng: ưu tiên, điểm chất lượng, gộp trùng thành bộ đếm, lô 500 ms.'],
  ['Fan-out theo tầng', `Phòng → ${E.nodes} gateway → ${k(E.perNode)} kết nối. Lớn hơn: thêm tầng relay.`],
  ['Giới hạn từng kết nối', 'Hàng gửi 8 lô, client chậm bỏ lô cũ. RAM có trần, không OOM dây chuyền.'],
  ['Thứ tự và resume', 'Id lô tăng dần (Redis Stream) = thứ tự + con trỏ resume + chống trùng.'],
  ['Sự cố và chi phí', 'Jitter + nhận có nhịp + JWT tại chỗ chống storm. Egress là khoản tốn nhất.'],
];

function TalkView({ n }: { n: number }) {
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {TALK.map(([t, d], i) => (
          <div key={t} style={card(i % 2 ? 'app' : 'dns', i < n)}>
            <b>
              {i + 1}. {t}
            </b>
            <div style={{ fontSize: 14 }}>{d}</div>
          </div>
        ))}
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const fanout: Fanout = inputs.fanout === 'raw' ? 'raw' : 'agg';
  const sample: Sample = inputs.sample === 'random' || inputs.sample === 'all' ? (inputs.sample as Sample) : 'smart';
  const on = (n: N) => s.shown.includes(n);
  const h = (n: N) => s.hl.includes(n);
  const bad = (n: N) => s.bad.includes(n);
  const p = s.pkt;
  const box = (n: N, title: string, sub: string, tone: Tone, children?: ReactNode) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={bad(n) ? 'danger' : tone} active={h(n) || bad(n)}>
        {children}
      </Box>
    );
  };
  const pills = (n: N) => (s.pills[n] ?? []).map((pl, i) => <Pill key={i} x={10} y={50 + i * 26} text={pl.text} tone={pl.tone} />);

  return (
    <Stage label="Bình luận livestream cho 1 triệu người xem">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'naive' && <NaiveView n={s.naive} />}
      {s.view === 'sample' && <SampleView sample={sample} dive={s.dive} />}
      {s.view === 'topo' && <TopoView fanout={fanout} scale10={s.scale10} />}
      {s.view === 'resume' && <ResumeView />}
      {s.view === 'cost' && <CostView n={s.cost} />}
      {s.view === 'talk' && <TalkView n={s.talk} />}
      {s.view === 'arch' && (
        <>
          {WIRES.map(([a, b, f, t, tone]) =>
            on(a) && on(b) ? <Wire key={a + b} from={f} to={t} tone={tone} arrow="end" active={h(a) && h(b)} /> : null,
          )}
          {box('viewers', 'Người xem', '1 triệu kết nối', 'app', pills('viewers'))}
          {box('writers', 'Người viết', 'POST bình luận', 'app', pills('writers'))}
          {box('gw', 'WS gateway', 'giữ kết nối, phát', 'net', pills('gw'))}
          {box('api', 'Comment API', 'giới hạn · lọc', 'kernel', pills('api'))}
          {box('pubsub', 'Pub/sub', 'kênh room:final', 'dns', pills('pubsub'))}
          {box('kafka', 'Kafka', '1 partition/phòng', 'dns', pills('kafka'))}
          {box('agg', 'Room aggregator', `lô mỗi ${E.batchMs} ms`, 'kernel', pills('agg'))}
          {box('store', 'Stream + Cassandra', 'resume · xem lại', 'ok', pills('store'))}
          {box('mod', 'Lọc spam', 'async', 'danger', pills('mod').slice(0, 1))}
          <Html x={630} y={60} w={320} h={390}>
            <div style={{ display: 'grid', gap: 8 }}>
              <MiniTable
                title="Số đo lúc này"
                tone="muted"
                head={[]}
                rows={s.metrics.map((m) => [m.k, <b style={{ color: `var(--c-${m.tone})` }}>{m.v}</b>])}
                empty="(chưa có số)"
              />
              <div style={{ ...card('muted'), fontSize: 13.5 }}>
                <div>
                  Fan-out: <b>{fanout === 'agg' ? 'gộp trước, 2 lô/s' : 'phát thô'}</b>
                </div>
                <div>
                  Chọn bình luận: <b>{SAMPLE_LABEL[sample]}</b>
                </div>
              </div>
            </div>
          </Html>
          {p && <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
        </>
      )}
      <Html x={10} y={466} w={940} h={70}>
        <div
          style={{
            borderTop: '1.5px dashed var(--line-2)',
            paddingTop: 6,
            fontSize: 15,
            color: s.status.tone === 'muted' ? 'var(--text)' : `var(--c-${s.status.tone})`,
          }}
        >
          {s.status.text}
        </div>
      </Html>
    </Stage>
  );
}

/* ================= Giải thích ================= */

function Explain() {
  return (
    <>
      <h2>1. Yêu cầu và SLO</h2>
      <p>
        Một phòng bình luận, {fmt(E.viewers)} người xem cùng lúc, {fmt(E.commentsIn)} bình luận/s lúc cao điểm. Đây là bài fan-out cực đoan: phía đọc lớn
        gấp một triệu lần phía ghi.
      </p>
      <ul>
        <li>
          <b>Chức năng</b>: xem thời gian thực, gửi bình luận, thả tim, bình luận ưu tiên (BLV/mod/VIP), bộ đếm tổng hợp, kiểm duyệt, xem lại.
        </li>
        <li>
          <b>SLO</b>: gửi → hiện p95 &lt; 2 s; ≤ {E.shownPerSec} bình luận/s mỗi người xem; bình luận ưu tiên 100%; thứ tự nhất quán trong phòng; kết nối
          lại không mất, không trùng trong 2 phút.
        </li>
        <li>
          <b>Điểm then chốt</b>: không phải ai cũng thấy mọi bình luận. Đây là yêu cầu sản phẩm, phải chốt sớm với người phỏng vấn.
        </li>
      </ul>

      <h2>2. Ước lượng</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
            <th>Hệ quả</th>
          </tr>
        </thead>
        <tbody>
          {EST_ROWS.map((r) => (
            <tr key={r.what}>
              <td>{r.what}</td>
              <td>
                <code>{r.calc}</code>
              </td>
              <td>{r.val}</td>
              <td>{r.so}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>3. Kiến trúc ngây thơ và chỗ gãy</h2>
      <p>
        Comment API <code>PUBLISH</code> từng bình luận, mỗi WS server gửi ngay cho mọi kết nối. Gãy ở: {k(E.naiveMsgs)} tin/s (~{fmt(E.naiveTbps)} Tbps);
        CPU gateway hết vào đóng khung và mã hoá; client không vẽ nổi; buffer của client chậm phình không giới hạn → OOM → {k(E.perNode)} người kết nối
        lại vào các node vốn đã quá tải → sập dây chuyền.
      </p>

      <h2>4. Kiến trúc đề xuất</h2>
      <ol>
        <li>
          <b>WS gateway</b> ({E.nodes} node, ~{k(E.perNode)} kết nối/node, 3 AZ): giữ kết nối, kiểm JWT tại chỗ, subscribe mỗi phòng một lần, hàng gửi
          giới hạn 8 lô.
        </li>
        <li>
          <b>Comment API</b>: giới hạn 1 bình luận/2 s/người, lọc trùng, chấm điểm spam (shadow-ban), đẩy Kafka key = phòng.
        </li>
        <li>
          <b>Room aggregator</b> (consumer duy nhất của partition): mỗi {E.batchMs} ms lấy ưu tiên, chọn top theo điểm, gộp bộ đếm, đóng lô.
        </li>
        <li>
          <b>Redis Stream + pub/sub</b>: <code>XADD feed:room MAXLEN ~ 240</code> (id = thứ tự + con trỏ resume), <code>PUBLISH room:room</code> tới các
          gateway.
        </li>
        <li>
          <b>Cassandra</b>: lưu mọi bình luận hợp lệ theo <code>(phòng, phút)</code> để xem lại; nằm ngoài đường nóng.
        </li>
      </ol>

      <h2>5. Đi sâu</h2>
      <h3>Chọn bình luận</h3>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Người xem thấy</th>
            <th>Vấn đề</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Gửi tất cả</td>
            <td>~{fmt(E.commentsIn)}/s</td>
            <td>{fmt(E.naiveTbps)} Tbps, không đọc được</td>
          </tr>
          <tr>
            <td>Ngẫu nhiên</td>
            <td>{E.shownPerSec}/s</td>
            <td>Toàn "GOAL" và rác; BLV gần như không ai thấy</td>
          </tr>
          <tr>
            <td>Ưu tiên + điểm + gộp</td>
            <td>{E.shownPerSec}/s + bộ đếm</td>
            <td>Cần mô hình chấm điểm, dễ bị chê "thiên vị"</td>
          </tr>
        </tbody>
      </table>
      <h3>Fan-out theo tầng</h3>
      <p>
        Không chỗ nào nhân một triệu một mình: phòng → {E.nodes} gateway (×{E.nodes}) → mỗi gateway ~{k(E.perNode)} kết nối. Gộp trước khi publish
        làm pub/sub nhẹ đi {fmt(E.pubRaw / E.pubAgg)} lần. Lên 10 triệu: thêm tầng relay, tách phòng nóng ra cụm riêng.
      </p>
      <h3>Thứ tự và resume</h3>
      <p>
        Một người ghi mỗi phòng (aggregator) gán id tăng dần. Client giữ <code>last_id</code>, kết nối lại thì <code>XRANGE (last_id +</code>, bỏ bản trùng
        theo id. Đảm bảo này là "không mất, không trùng trong cửa sổ 2 phút" chứ không phải exactly-once tuyệt đối; ngoài cửa sổ thì chỉ lấy lô mới.
      </p>

      <h2>6. Kịch bản lỗi</h2>
      <ul>
        <li>
          <b>Gateway chết</b>: {k(E.perNode)} kết nối; client full jitter rải trong vài giây; resume theo id; không ai mất lô.
        </li>
        <li>
          <b>Phòng nóng</b> (10 triệu người): aggregator 2 tầng (16 worker lọc/đếm song song theo hash user, 1 aggregator chọn cuối); gộp trước khi
          publish; tầng relay; cụm pub/sub riêng cho phòng top.
        </li>
        <li>
          <b>Reconnect storm</b>: gateway nhận ≤ 2.000 kết nối mới/s/node, đóng 1013 kèm gợi ý chờ; JWT kiểm tại chỗ; client full jitter; deploy thì
          drain dần.
        </li>
        <li>
          <b>Aggregator chết</b>: Kafka rebalance cho consumer khác trong vài giây; id vẫn tăng vì Redis Stream sinh id; mất tối đa một lô đang gộp (chấp
          nhận được với bình luận).
        </li>
      </ul>

      <h2>7. Chi phí</h2>
      <p>
        ~{usd(E.costTotal)} cho một buổi {E.hours} giờ, trong đó egress {usd(E.costEgress)}. Tối ưu từng byte trong lô (permessage-deflate, protobuf), vì
        mỗi byte nhân với một triệu người và hai lần mỗi giây.
      </p>

      <h2>Vận hành: số cần nhìn</h2>
      <ul>
        <li>Kết nối mỗi gateway, tốc độ kết nối mới, tỷ lệ đóng 1006 (bất thường).</li>
        <li>Consumer lag của aggregator theo phòng; độ trễ gửi → hiện p95 (đo bằng client gắn timestamp).</li>
        <li>Tỷ lệ lô bị bỏ vì client chậm; RAM buffer mỗi node.</li>
        <li>Tin/s mỗi kênh pub/sub; CPU shard Redis chứa phòng nóng.</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Subscribe một kênh cho mỗi người xem.</b> Một triệu subscriber trên Redis. Gateway subscribe một lần, tự phát.
        </li>
        <li>
          <b>Buffer gửi không giới hạn.</b> Client chậm giết cả node.
        </li>
        <li>
          <b>Gọi auth service khi kết nối.</b> Storm đầu tiên sẽ kéo sập auth.
        </li>
        <li>
          <b>Retry cố định 1 giây.</b> Mọi client đồng bộ nhịp với nhau. Luôn có jitter.
        </li>
        <li>
          <b>Phát thả tim từng cái.</b> Chỉ đếm.
        </li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# Redis: stream làm ring buffer + con trỏ resume
redis-cli XADD feed:final MAXLEN ~ 240 '*' b '{"c":["GOAL"],"n":{"heart":18204}}'
redis-cli XRANGE feed:final '(1764487500121-0' +
redis-cli PUBLISH room:final '...'
redis-cli PUBSUB NUMSUB room:final       # số gateway đang nghe

# Rate limit 1 bình luận / 2 s
redis-cli SET rl:u:883 1 NX PX 2000      # lần 2 trong 2 s → (nil)

# Tải thử kết nối WebSocket (k6), 20.000 kết nối vào một gateway
k6 run --vus 20000 --duration 10m ws-viewers.js

# Kafka: lag của aggregator
kafka-consumer-groups --bootstrap-server kafka:9092 --describe --group room-aggregator`}</code>
      </pre>

      <h2>Nếu phỏng vấn</h2>
      <ol>
        {TALK.map(([t, d]) => (
          <li key={t}>
            <b>{t}</b>: {d}
          </li>
        ))}
      </ol>

      <h2>Bài tập tự làm</h2>
      <p>
        Dựng một gateway WebSocket nhỏ (Go hoặc Node) subscribe một kênh Redis và phát cho các kết nối, có hàng gửi giới hạn và drop-oldest. Viết
        aggregator đọc Kafka, đóng lô 500 ms vào Redis Stream. Dùng k6 mở 20.000 kết nối, giả lập 10% client chậm (đọc chậm), đo RAM node; rồi tắt
        gateway và đo thời gian kết nối lại với và không có jitter.
      </p>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/networking/websocket">WebSocket</a>, <a href="/courses/capstone/chat-realtime">Chat realtime</a>.
        </li>
        <li>
          <a href="/courses/networking/backpressure">Backpressure</a>, <a href="/courses/scalability-reliability/retry-backoff">Retry &amp; backoff</a>.
        </li>
        <li>
          <a href="/courses/infrastructure-devops/kafka">Kafka</a>, <a href="/courses/distributed-systems/message-queue">Message queue</a>,{' '}
          <a href="/courses/scalability-reliability/redis-cache">Redis</a>.
        </li>
        <li>
          <a href="/courses/api-security/rate-limiting">Rate limiting</a>, <a href="/courses/system-design/news-feed">News feed</a> (fan-out khi ghi hay
          khi đọc).
        </li>
        <li>
          <a href="/courses/capstone/ticket-surge">Mở bán vé 2 triệu người</a>, <a href="/courses/capstone/ride-dispatch">Điều phối xe</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'live-comments',
  section: 'capstone',
  order: 932,
  level: 'Senior',
  title: 'Bình luận livestream cho 1 triệu người xem',
  short: 'Fan-out 1 → 1.000.000: pub/sub nhiều tầng, lấy mẫu và giới hạn tốc độ',
  summary:
    'Mỗi bình luận phải tới 1 triệu kết nối: tầng gateway WebSocket, pub/sub theo phòng, gộp và lấy mẫu khi quá nhiều, ưu tiên bình luận của người nổi tiếng, chống spam và reconnect hàng loạt.',
  code: [
    { name: 'live', lang: 'go', source: '', variants: LIVE, caption: 'Nhận + giới hạn + lọc, aggregator theo phòng, gateway fan-out, resume theo id' },
    { name: 'capacity.txt', lang: 'text', source: CAP, caption: 'Ước lượng (tính trong code), cấu hình và bảng Cassandra' },
  ],
  inputs: [
    {
      key: 'fanout',
      label: 'Fan-out qua pub/sub',
      type: 'select',
      options: [
        { value: 'agg', label: 'Gộp ở aggregator, 2 lô/giây' },
        { value: 'raw', label: 'Phát thô, gateway tự lấy mẫu' },
      ],
    },
    {
      key: 'sample',
      label: 'Chọn bình luận khi quá nhiều',
      type: 'select',
      options: [
        { value: 'smart', label: 'Ưu tiên + điểm chất lượng + gộp trùng' },
        { value: 'random', label: 'Lấy mẫu ngẫu nhiên' },
        { value: 'all', label: 'Gửi tất cả' },
      ],
    },
    {
      key: 'incident',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'gw', label: 'Một gateway chết (21k kết nối)' },
        { value: 'hot', label: 'Phòng nóng khi lên 10 triệu người' },
        { value: 'storm', label: 'Reconnect storm 1 triệu kết nối' },
        { value: 'none', label: 'Không có' },
      ],
    },
  ],
  defaults: { fanout: 'agg', sample: 'smart', incident: 'gw' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người xem, người viết' },
    { tone: 'net', label: 'Gateway WebSocket' },
    { tone: 'dns', label: 'Kafka, pub/sub, giai đoạn hiện tại' },
    { tone: 'kernel', label: 'Comment API, aggregator' },
    { tone: 'ok', label: 'Stream, lưu trữ, an toàn' },
    { tone: 'danger', label: 'Spam, quá tải, sự cố' },
  ],
};

export default lesson;
