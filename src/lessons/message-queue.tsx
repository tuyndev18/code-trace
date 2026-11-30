import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Mover, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type CId = 'C1' | 'C2';

interface Meta {
  tries: number;
  owner: CId | null;
  /** Thời điểm hết visibility timeout (giây). */
  until: number;
}

interface Cons {
  status: string;
  tone: Tone;
  task: string;
}

interface S {
  t: number;
  queue: number[];
  inflight: number[];
  dlq: number[];
  done: number[];
  meta: Record<number, Meta>;
  c: Record<CId, Cons>;
  charges: { id: number; dup: boolean }[];
  processed: number[];
  prod: string;
  pkt: { key: string; at: 'prod' | CId; text: string; tone: Tone } | null;
  active: string[];
}

const VIS = 30;
const MAX_RECEIVE = 3;
const IDS = [1, 2, 3, 4];

const CONSUMER: CodeFile['variants'] = {
  go: {
    file: 'consumer.go',
    source: `// consumer.go: worker đọc từ queue "orders" (aws-sdk-go-v2 SQS + pgx)
for {
	out, _ := sqsc.ReceiveMessage(ctx, &sqs.ReceiveMessageInput{QueueUrl: &url, «recv»
		MaxNumberOfMessages: 1, VisibilityTimeout: 30, WaitTimeSeconds: 20}) «recv»
	for _, m := range out.Messages {
		var o Order
		if err := json.Unmarshal([]byte(*m.Body), &o); err != nil { // poison message lỗi ở đây «parse»
			log.Print(err) // không ack: hết visibility timeout thì được giao lại «catch»
			continue «catch»
		}
		err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error { «tx»
			tag, err := tx.Exec(ctx, "INSERT INTO processed_ids(id) VALUES ($1) ON CONFLICT DO NOTHING", o.ID) «dedup»
			if err != nil || tag.RowsAffected() == 0 { // 0 dòng: đã xử lý rồi → bỏ qua «dedup»
				return err «dedup»
			}
			_, err = tx.Exec(ctx, "UPDATE wallets SET balance = balance - $2 WHERE user_id = $1", o.UserID, o.Amount) «charge»
			return err
		}) // hàm trả nil → COMMIT, có lỗi → ROLLBACK «commit»
		if err != nil {
			log.Print(err) // không ack «catch»
			continue
		}
		sqsc.DeleteMessage(ctx, &sqs.DeleteMessageInput{QueueUrl: &url, ReceiptHandle: m.ReceiptHandle}) // ack: broker xoá «ack»
	}
}
`,
  },
  node: {
    file: 'consumer.ts',
    source: `// consumer.ts: worker đọc từ queue "orders" (@aws-sdk/client-sqs + pg)
while (true) {
  const { Messages = [] } = await sqs.send(new ReceiveMessageCommand({ «recv»
    QueueUrl, MaxNumberOfMessages: 1, VisibilityTimeout: 30, WaitTimeSeconds: 20 })); «recv»
  for (const m of Messages) {
    const db = await pool.connect();
    try {
      const order = JSON.parse(m.Body!);          // poison message ném lỗi ở đây «parse»
      await db.query("BEGIN"); «tx»
      const { rowCount } = await db.query( «dedup»
        "INSERT INTO processed_ids(id) VALUES ($1) ON CONFLICT DO NOTHING", [order.id]); «dedup»
      if (rowCount === 1)                         // 0: đã xử lý rồi → bỏ qua «dedup»
        await db.query("UPDATE wallets SET balance = balance - $2 WHERE user_id = $1", [order.userId, order.amount]); «charge»
      await db.query("COMMIT"); «commit»
      await sqs.send(new DeleteMessageCommand({ QueueUrl, ReceiptHandle: m.ReceiptHandle })); // ack: broker xoá «ack»
    } catch (err) { «catch»
      await db.query("ROLLBACK"); console.error(err); // không ack: hết visibility «catch»
    } finally { db.release(); }                   // timeout thì được giao lại «catch»
  }
}
`,
  },
  java: {
    file: 'OrderWorker.java',
    source: `// OrderWorker.java: worker đọc từ queue "orders" (AWS SDK v2 + JdbcTemplate)
@Scheduled(fixedDelay = 1)
void poll() {
  var req = ReceiveMessageRequest.builder().queueUrl(url) «recv»
      .maxNumberOfMessages(1).visibilityTimeout(30).waitTimeSeconds(20).build(); «recv»
  for (Message m : sqs.receiveMessage(req).messages()) {
    try {
      Order o = json.readValue(m.body(), Order.class);  // poison message ném lỗi ở đây «parse»
      tx.executeWithoutResult(st -> { «tx»
        int fresh = jdbc.update("INSERT INTO processed_ids(id) VALUES (?) ON CONFLICT DO NOTHING", o.id()); «dedup»
        if (fresh == 0) return;                         // đã xử lý rồi → bỏ qua «dedup»
        jdbc.update("UPDATE wallets SET balance = balance - ? WHERE user_id = ?", o.amount(), o.userId()); «charge»
      });                                               // COMMIT «commit»
      sqs.deleteMessage(b -> b.queueUrl(url).receiptHandle(m.receiptHandle())); // ack: broker xoá «ack»
    } catch (Exception e) { «catch»
      log.error("xử lý lỗi", e);                       // không ack: hết visibility «catch»
    }                                                   // timeout thì được giao lại «catch»
  }
}
`,
  },
  csharp: {
    file: 'Worker.cs',
    source: `// Worker.cs: worker đọc từ queue "orders" (AWSSDK.SQS + Npgsql + Dapper)
while (!ct.IsCancellationRequested)
{
    var res = await sqs.ReceiveMessageAsync(new ReceiveMessageRequest { «recv»
        QueueUrl = url, MaxNumberOfMessages = 1, VisibilityTimeout = 30, WaitTimeSeconds = 20 }); «recv»
    foreach (var m in res.Messages)
    {
        try
        {
            var o = JsonSerializer.Deserialize<Order>(m.Body)!;  // poison message ném lỗi ở đây «parse»
            await using var tx = await db.BeginTransactionAsync(); «tx»
            var fresh = await db.ExecuteAsync( «dedup»
                "INSERT INTO processed_ids(id) VALUES (@Id) ON CONFLICT DO NOTHING", new { o.Id }, tx); «dedup»
            if (fresh == 1)                                       // 0: đã xử lý rồi → bỏ qua «dedup»
                await db.ExecuteAsync("UPDATE wallets SET balance = balance - @Amount WHERE user_id = @UserId", o, tx); «charge»
            await tx.CommitAsync(); «commit»
            await sqs.DeleteMessageAsync(url, m.ReceiptHandle);  // ack: broker xoá «ack»
        }
        catch (Exception ex) «catch»
        {
            logger.LogError(ex, "xử lý lỗi");                    // không ack: hết visibility «catch»
        }                                                         // timeout thì được giao lại «catch»
    }
}
`,
  },
  rust: {
    file: 'worker.rs',
    source: `// worker.rs: worker đọc từ queue "orders" (aws-sdk-sqs + sqlx)
loop {
    let out = sqs.receive_message().queue_url(&url).max_number_of_messages(1) «recv»
        .visibility_timeout(30).wait_time_seconds(20).send().await?; «recv»
    for m in out.messages() {
        let res: anyhow::Result<()> = async {
            let o: Order = serde_json::from_str(m.body().unwrap_or(""))?; // poison message lỗi ở đây «parse»
            let mut tx = pool.begin().await?; «tx»
            let fresh = sqlx::query("INSERT INTO processed_ids(id) VALUES ($1) ON CONFLICT DO NOTHING") «dedup»
                .bind(o.id).execute(&mut *tx).await?.rows_affected() == 1; // false: đã xử lý → bỏ qua «dedup»
            if fresh {
                sqlx::query("UPDATE wallets SET balance = balance - $2 WHERE user_id = $1") «charge»
                    .bind(o.user_id).bind(o.amount).execute(&mut *tx).await?; «charge»
            }
            tx.commit().await?; «commit»
            sqs.delete_message().queue_url(&url) // ack: broker xoá «ack»
                .receipt_handle(m.receipt_handle().unwrap_or_default()).send().await?; «ack»
            Ok(())
        }.await;
        if let Err(e) = res { «catch»
            tracing::error!("{e:#}"); // không ack: hết visibility timeout thì được giao lại «catch»
        }
    }
}
`,
  },
};

const PRODUCER: CodeFile['variants'] = {
  go: {
    file: 'producer.go',
    source: `// producer.go: orders-api (net/http + pgx + SQS)
http.HandleFunc("POST /orders", func(w http.ResponseWriter, r *http.Request) {
	var o Order
	json.NewDecoder(r.Body).Decode(&o)
	err := pool.QueryRow(r.Context(), «insert»
		"INSERT INTO orders(user_id, amount) VALUES ($1, $2) RETURNING id", o.UserID, o.Amount).Scan(&o.ID) «insert»
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	body, _ := json.Marshal(o)
	_, err = sqsc.SendMessage(r.Context(), &sqs.SendMessageInput{ // chờ broker lưu «send»
		QueueUrl: &url, MessageBody: aws.String(string(body))}) «send»
	if err != nil {
		http.Error(w, err.Error(), 503)
		return
	}
	w.WriteHeader(http.StatusAccepted) // 202: xử lý sau «reply»
	json.NewEncoder(w).Encode(map[string]int64{"id": o.ID}) «reply»
})
`,
  },
  node: {
    file: 'producer.ts',
    source: `// producer.ts: orders-api (express + pg + @aws-sdk/client-sqs)
app.post("/orders", async (req, res) => {
  const { rows: [order] } = await pool.query( «insert»
    "INSERT INTO orders(user_id, amount) VALUES ($1, $2) RETURNING *", [req.body.userId, req.body.amount]); «insert»
  await sqs.send(new SendMessageCommand({ QueueUrl, MessageBody: JSON.stringify(order) })); // chờ broker lưu «send»
  res.status(202).json({ id: order.id });                 // xử lý sau «reply»
});
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// OrderController.java: orders-api (Spring Boot + JdbcTemplate + AWS SDK v2)
@PostMapping("/orders")
ResponseEntity<Map<String, Long>> create(@RequestBody Order o) throws JsonProcessingException {
  Long id = jdbc.queryForObject("INSERT INTO orders(user_id, amount) VALUES (?, ?) RETURNING id", «insert»
      Long.class, o.userId(), o.amount()); «insert»
  String body = json.writeValueAsString(o.withId(id));
  sqs.sendMessage(b -> b.queueUrl(url).messageBody(body)); // chờ broker lưu «send»
  return ResponseEntity.accepted().body(Map.of("id", id)); // 202: xử lý sau «reply»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: orders-api (ASP.NET Core minimal API + Dapper + AWSSDK.SQS)
app.MapPost("/orders", async (Order o, NpgsqlDataSource db, IAmazonSQS sqs) =>
{
    await using var conn = await db.OpenConnectionAsync();
    o = o with { Id = await conn.ExecuteScalarAsync<long>( «insert»
        "INSERT INTO orders(user_id, amount) VALUES (@UserId, @Amount) RETURNING id", o) }; «insert»
    await sqs.SendMessageAsync(queueUrl, JsonSerializer.Serialize(o)); // chờ broker lưu «send»
    return Results.Accepted(value: new { id = o.Id });                 // 202: xử lý sau «reply»
});
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: orders-api (axum + sqlx + aws-sdk-sqs)
async fn create_order(State(st): State<AppState>, Json(mut o): Json<Order>)
    -> Result<(StatusCode, Json<Value>), AppError> {
    o.id = sqlx::query_scalar("INSERT INTO orders(user_id, amount) VALUES ($1, $2) RETURNING id") «insert»
        .bind(o.user_id).bind(o.amount).fetch_one(&st.db).await?; «insert»
    st.sqs.send_message().queue_url(&st.queue_url) // chờ broker lưu «send»
        .message_body(serde_json::to_string(&o)?).send().await?; «send»
    Ok((StatusCode::ACCEPTED, Json(json!({ "id": o.id })))) // 202: xử lý sau «reply»
}
`,
  },
};

const QUEUE_CFG = `# cấu hình queue "orders" (mô phỏng kiểu Amazon SQS)
visibility_timeout = 30s        # ẩn message khi đã giao cho consumer
max_receive_count  = 3          # nhận quá 3 lần chưa ack → DLQ
dead_letter_queue  = orders-dlq
retention          = 4d         # message chưa ai xử lý giữ tối đa 4 ngày
`;

function build(inputs: Record<string, unknown>) {
  const crash = inputs.crash !== false;
  const poison = inputs.poison !== false;
  const idem = inputs.idem !== false;

  const r = recorder<S>({
    t: 0,
    queue: [],
    inflight: [],
    dlq: [],
    done: [],
    meta: Object.fromEntries(IDS.map((id) => [id, { tries: 0, owner: null, until: 0 }])),
    c: {
      C1: { status: 'idle · chờ message', tone: 'muted', task: '' },
      C2: { status: 'idle · chờ message', tone: 'muted', task: '' },
    },
    charges: [],
    processed: [],
    prod: 'chưa gửi gì',
    pkt: null,
    active: [],
  });
  const s = r.state;

  const receive = (c: CId, id: number) => {
    s.queue = s.queue.filter((x) => x !== id);
    s.inflight.push(id);
    const m = s.meta[id];
    m.tries += 1;
    m.owner = c;
    m.until = s.t + VIS;
    s.c[c] = { status: `xử lý #${id}`, tone: 'app', task: `nhận #${id} (lần ${m.tries})` };
  };
  const ack = (c: CId, id: number) => {
    s.inflight = s.inflight.filter((x) => x !== id);
    s.done.push(id);
    s.meta[id].owner = null;
    s.c[c] = { status: 'idle · chờ message', tone: 'muted', task: `đã ack #${id}` };
  };
  /** Xử lý thành công: ghi DB (có/không dedup). Trả true nếu bị trừ tiền lặp. */
  const handle = (c: CId, id: number) => {
    const seen = s.processed.includes(id);
    if (idem && seen) {
      s.c[c] = { status: `bỏ qua #${id}`, tone: 'ok', task: `processed_ids đã có ${id}` };
      return false;
    }
    if (!seen) s.processed.push(id);
    s.charges.push({ id, dup: seen });
    s.c[c] = { status: `xử lý #${id}`, tone: seen ? 'danger' : 'app', task: seen ? `trừ tiền #${id} LẦN 2!` : `trừ tiền đơn #${id}` };
    return seen;
  };
  const expire = (id: number) => {
    s.inflight = s.inflight.filter((x) => x !== id);
    s.queue.unshift(id);
    s.meta[id].owner = null;
  };

  /* ---------- 1. Publish ---------- */
  r.step({
    title: 'Producer, broker và hai consumer',
    note: (
      <>
        <p>
          <code>orders-api</code> nhận đơn hàng rồi muốn trừ tiền trong ví của khách (ghi sổ ở DB <code>payments</code>). Việc này chậm và
          dễ lỗi khi tải cao, nên thay vì làm ngay trong request,
          API bỏ một <b>message</b> vào <b>queue</b> trên broker rồi trả lời 202 ngay. Hai worker <b>C1</b>, <b>C2</b> lấy message ra xử lý
          ở tốc độ của riêng chúng.
        </p>
        <p>
          Queue tách người gửi khỏi người xử lý: API không cần biết có bao nhiêu worker, worker chết thì việc vẫn nằm chờ trong queue.
        </p>
      </>
    ),
    code: 'queue.conf:1-5',
    log: log.os('broker: queue "orders" ready, 2 consumers'),
  });

  r.step(
    {
      title: 'Producer gửi message #1',
      note: (
        <p>
          API lưu đơn vào DB rồi gửi message vào queue (<code>SendMessage</code>). Lệnh này <b>chờ broker xác nhận</b> đã ghi message xuống đĩa (hoặc sao chép
          sang đủ replica). Chỉ khi đó message mới thật sự an toàn.
        </p>
      ),
      code: 'producer:@insert,@send',
      log: log.net('producer → broker: SEND #1'),
    },
    () => {
      s.pkt = { key: 'pub1', at: 'prod', text: 'SEND #1', tone: 'app' };
      s.active = ['prod'];
      s.prod = 'gửi #1 …';
    },
  );

  r.step(
    {
      title: 'Broker lưu #1; producer gửi tiếp #2, #3, #4',
      note: (
        <>
          <p>
            Broker ghi #1 vào queue và trả xác nhận. API trả <code>202 Accepted</code> cho người dùng: "đã nhận, sẽ xử lý". Thêm ba đơn nữa
            tới, queue có 4 message đang chờ.
          </p>
          <p className="muted">Lưu ý: ghi DB rồi mới send là hai thao tác tách rời. Nếu crash ở giữa sẽ mất message (bài Transactional outbox).</p>
        </>
      ),
      code: 'producer:@send,@reply',
      log: [log.ok('broker: stored #1 → confirm'), log.net('producer → broker: SEND #2, #3, #4')],
    },
    () => {
      s.queue = [1, 2, 3, 4];
      s.pkt = { key: 'pub2', at: 'prod', text: 'SEND #2..#4', tone: 'app' };
      s.prod = 'đã gửi #1–#4 · 202';
      s.active = ['broker'];
    },
  );

  /* ---------- 2. Receive & visibility ---------- */
  r.step(
    {
      title: 'C1 nhận #1: message bị ẩn, chưa bị xoá',
      note: (
        <>
          <p>
            C1 gọi <code>ReceiveMessage</code>. Broker giao #1 nhưng <b>không xoá</b>: nó chuyển #1 sang trạng thái <b>in-flight</b> và ẩn đi trong{' '}
            <b>{VIS} giây</b> (visibility timeout). Consumer khác không thấy #1 nữa.
          </p>
          <p>
            Tại sao không xoá luôn? Vì broker không biết C1 có xử lý xong hay không. Nếu xoá ngay mà C1 chết giữa chừng thì đơn #1 mất vĩnh
            viễn.
          </p>
        </>
      ),
      code: 'consumer:@recv',
      log: log.net(`broker → C1: #1 (ẩn tới t=${1 + VIS}s)`),
    },
    () => {
      s.t = 1;
      receive('C1', 1);
      s.pkt = { key: 'rc1', at: 'C1', text: 'MSG #1', tone: 'kernel' };
      s.active = ['C1'];
    },
  );

  r.step(
    {
      title: 'C2 nhận #2 (competing consumers)',
      note: (
        <p>
          C2 cũng gọi <code>ReceiveMessage</code>. #1 đang ẩn nên broker giao message kế tiếp là #2. Nhiều consumer cùng đọc một queue và chia nhau
          việc: muốn xử lý nhanh hơn chỉ cần thêm worker. Bình thường mỗi message chỉ đến <b>một</b> consumer tại một thời điểm (SQS
          standard queue thỉnh thoảng vẫn giao trùng, nên đừng dựa vào điều này để đảm bảo đúng).
        </p>
      ),
      code: 'consumer:@recv',
      log: log.net(`broker → C2: #2 (ẩn tới t=${2 + VIS}s)`),
    },
    () => {
      s.t = 2;
      receive('C2', 2);
      s.pkt = { key: 'rc2', at: 'C2', text: 'MSG #2', tone: 'kernel' };
      s.active = ['C2'];
    },
  );

  r.step(
    {
      title: 'C2 xử lý #2: ghi DB trong một transaction',
      note: (
        <>
          <p>
            C2 parse message, rồi trong <b>cùng một transaction</b>: ghi id đơn 2 vào bảng <code>processed_ids</code> và trừ tiền. Bảng{' '}
            <code>processed_ids</code> có khoá chính là id, nên mỗi id chỉ chèn được một lần.
          </p>
          <p className="muted">
            Dedup theo <code>order.id</code> (id do producer đặt), không theo MessageId của broker: producer gửi lại vì timeout thì broker cấp
            MessageId mới cho cùng một đơn. Cách này đúng vì trừ tiền nằm <b>trong cùng DB</b>; nếu gọi API bên ngoài thì phải gửi kèm
            idempotency key cho bên đó.
          </p>
          {!idem && (
            <p className="muted">
              (Inputs: consumer <b>không</b> idempotent, tức là bỏ bước INSERT vào <code>processed_ids</code>. C2 chỉ trừ tiền.)
            </p>
          )}
        </>
      ),
      code: idem ? 'consumer:@parse,@tx,@dedup,@charge,@commit' : 'consumer:@parse,@tx,@charge,@commit',
      log: log.app('C2: charge order #2'),
    },
    () => {
      s.t = 4;
      s.pkt = null;
      handle('C2', 2);
      s.active = ['C2', 'db'];
    },
  );

  r.step(
    {
      title: 'C2 ack #2: broker xoá hẳn',
      note: (
        <p>
          Xong việc, C2 gửi <b>ack</b> (kèm receipt handle của lần nhận này). Lúc này broker mới <b>xoá</b> #2. Thứ tự luôn là{' '}
          <b>xử lý xong → ack</b>, không bao giờ ngược lại.
        </p>
      ),
      code: 'consumer:@ack',
      log: log.ok('C2 → broker: ACK #2 → deleted'),
    },
    () => {
      s.t = 5;
      ack('C2', 2);
      s.pkt = { key: 'ack2', at: 'C2', text: 'ACK #2', tone: 'ok' };
      s.active = ['C2', 'broker'];
    },
  );

  r.step(
    {
      title: 'C1 xử lý #1: đã trừ tiền',
      note: (
        <p>
          C1 chậm hơn một chút. Nó cũng ghi <code>processed_ids</code> và trừ tiền cho đơn #1. Transaction đã commit: tiền đã bị trừ thật.
          Bước còn lại chỉ là gửi ack.
        </p>
      ),
      code: 'consumer:@parse,@tx,@dedup,@charge,@commit',
      log: log.app('C1: charge order #1 (committed)'),
    },
    () => {
      s.t = 8;
      s.pkt = null;
      handle('C1', 1);
      s.active = ['C1', 'db'];
    },
  );

  if (crash) {
    r.step(
      {
        title: 'C1 sập ngay trước khi ack',
        note: (
          <>
            <p>
              Pod của C1 bị OOM-kill đúng lúc vừa COMMIT xong, chưa kịp gửi ack. DB đã trừ tiền, nhưng broker <b>không nhận được ack</b>. Từ góc nhìn
              của broker, #1 vẫn "đang được xử lý".
            </p>
            <p>
              Khoảng hở này không tránh được: DB và broker là hai hệ thống riêng, không thể commit DB và ack broker trong một thao tác nguyên
              tử. Đảo thứ tự (ack trước, xử lý sau) thì thành at-most-once: chết giữa chừng là mất đơn.
            </p>
          </>
        ),
        code: 'consumer:@commit,@ack',
        log: log.warn('C1 crashed (no ack for #1)'),
      },
      () => {
        s.t = 9;
        s.c.C1 = { status: 'SẬP', tone: 'danger', task: 'chết trước dòng ack' };
        s.active = ['C1'];
      },
    );
    r.step(
      {
        title: `t = ${VIS + 1}s: hết visibility timeout, #1 hiện lại`,
        note: (
          <>
            <p>
              30 giây trôi qua mà không có ack. Broker coi như consumer đã thất bại và cho #1 <b>hiện lại</b> trong queue để giao cho người
              khác. Không cần ai báo lỗi; chỉ cần im lặng quá lâu.
            </p>
            <p>
              Đó là cam kết <b>at-least-once</b>: mỗi message được xử lý <i>ít nhất</i> một lần, nhưng có thể <b>nhiều hơn một lần</b>.
            </p>
          </>
        ),
        code: 'queue.conf:2',
        log: log.warn('broker: #1 visibility timeout → visible again'),
      },
      () => {
        s.t = VIS + 1;
        expire(1);
        s.active = ['broker'];
      },
    );
    r.step(
      {
        title: 'C2 nhận lại #1 (lần nhận thứ 2)',
        note: (
          <p>
            C2 đang rảnh nên nhận #1. Broker đếm đây là lần nhận thứ 2. C2 không biết #1 đã từng được xử lý; message trông y hệt lần đầu.
          </p>
        ),
        code: 'consumer:@recv',
        log: log.net('broker → C2: #1 (receiveCount=2)'),
      },
      () => {
        s.t = VIS + 2;
        receive('C2', 1);
        s.pkt = { key: 'rc1b', at: 'C2', text: 'MSG #1', tone: 'kernel' };
        s.active = ['C2'];
      },
    );
    r.step(
      {
        title: idem ? 'Consumer idempotent: thấy id 1 rồi, bỏ qua' : 'Không idempotent: trừ tiền đơn #1 lần thứ hai!',
        note: idem ? (
          <>
            <p>
              <code>INSERT … ON CONFLICT DO NOTHING</code> vào <code>processed_ids</code> không chèn được dòng nào vì id 1 đã có (do C1 ghi trước khi chết). C2 bỏ qua phần trừ
              tiền. Xử lý message này lần 2 cho <b>cùng kết quả</b> như lần 1: đó là <b>idempotent</b>.
            </p>
            <p>
              at-least-once + idempotent consumer = <b>effectively-once</b>: message có thể được giao nhiều lần, nhưng hiệu ứng chỉ xảy ra
              một lần.
            </p>
          </>
        ) : (
          <>
            <p>
              Không có bảng dedup, C2 trừ tiền đơn #1 lần nữa. Khách hàng bị trừ <b>hai lần</b>. Đây là lỗi kinh điển khi tin rằng queue giao
              "đúng một lần".
            </p>
            <p>Bật lại Inputs → Consumer idempotent để xem cách sửa.</p>
          </>
        ),
        code: idem ? 'consumer:@dedup' : 'consumer:@charge',
        log: idem ? log.ok('C2: #1 đã xử lý → skip') : log.warn('C2: charge #1 AGAIN (double charge)'),
      },
      () => {
        s.t = VIS + 3;
        s.pkt = null;
        handle('C2', 1);
        s.active = ['C2', 'db'];
      },
    );
    r.step(
      {
        title: 'C2 ack #1; C1 được khởi động lại',
        note: (
          <p>
            Dù bỏ qua hay xử lý, C2 vẫn phải <b>ack</b>, nếu không #1 sẽ cứ quay lại mãi. Trong lúc đó Kubernetes khởi động lại C1, và nó tiếp
            tục vòng lặp <code>ReceiveMessage</code> như chưa có gì xảy ra. Không có trạng thái nào cần khôi phục: mọi thứ nằm ở broker và DB.
          </p>
        ),
        code: 'consumer:@ack',
        log: [log.ok('C2 → broker: ACK #1 → deleted'), log.os('C1 restarted')],
      },
      () => {
        s.t = VIS + 4;
        ack('C2', 1);
        s.c.C1 = { status: 'idle · chờ message', tone: 'muted', task: 'vừa khởi động lại' };
        s.pkt = { key: 'ack1', at: 'C2', text: 'ACK #1', tone: 'ok' };
        s.active = ['C2', 'broker'];
      },
    );
  } else {
    r.step(
      {
        title: 'C1 ack #1',
        note: (
          <p>
            Không có sự cố: C1 gửi ack, broker xoá #1. Mọi thứ trơn tru. Bật Inputs → <b>Consumer sập</b> để thấy chuyện gì xảy ra nếu C1 chết
            ngay trước dòng này.
          </p>
        ),
        code: 'consumer:@ack',
        log: log.ok('C1 → broker: ACK #1 → deleted'),
      },
      () => {
        s.t = 9;
        ack('C1', 1);
        s.pkt = { key: 'ack1', at: 'C1', text: 'ACK #1', tone: 'ok' };
        s.active = ['C1', 'broker'];
      },
    );
  }

  /* ---------- 3. Poison & DLQ ---------- */
  const t0 = s.t;
  r.step(
    {
      title: 'C2 nhận #3, C1 nhận #4',
      note: <p>Hai message còn lại được chia cho hai consumer. Cả hai bị ẩn trong {VIS} giây.</p>,
      code: 'consumer:@recv',
      log: log.net('broker → C2: #3, → C1: #4'),
    },
    () => {
      s.t = t0 + 1;
      receive('C2', 3);
      receive('C1', 4);
      s.pkt = null;
      s.active = ['C1', 'C2'];
    },
  );

  if (!poison) {
    r.step(
      {
        title: 'Cả hai xử lý xong và ack',
        note: (
          <p>
            #3 và #4 đều hợp lệ, được xử lý và ack. Queue trống. Bật Inputs → <b>Poison message</b> để xem một message hỏng làm gì với
            consumer.
          </p>
        ),
        code: 'consumer:@parse,@tx,@dedup,@charge,@commit,@ack',
        log: log.ok('ACK #3, ACK #4 → queue trống'),
      },
      () => {
        s.t = t0 + 3;
        handle('C2', 3);
        handle('C1', 4);
        ack('C2', 3);
        ack('C1', 4);
        s.active = ['C1', 'C2', 'db'];
      },
    );
  } else {
    r.step(
      {
        title: 'C2 xong #3; C1 gặp lỗi khi parse #4',
        note: (
          <>
            <p>
              #3 bình thường, C2 xử lý và ack. Nhưng body của #4 bị hỏng (một bản build lỗi của producer gửi JSON cụt).{' '}
              Bước parse JSON báo lỗi, nhánh xử lý lỗi (<code>catch</code> / <code>err != nil</code>) chạy, ghi log và <b>không ack</b>.
            </p>
            <p>Không ack là đúng: consumer không biết lỗi tạm thời (DB chết 1 giây) hay vĩnh viễn, nên để broker giao lại.</p>
          </>
        ),
        code: 'consumer:@parse,@catch',
        log: [log.ok('C2: ACK #3'), log.warn('C1: SyntaxError: Unexpected end of JSON (#4)')],
      },
      () => {
        s.t = t0 + 3;
        handle('C2', 3);
        ack('C2', 3);
        s.c.C1 = { status: 'lỗi #4', tone: 'danger', task: 'parse JSON lỗi, không ack' };
        s.active = ['C1'];
      },
    );
    for (let attempt = 2; attempt <= MAX_RECEIVE; attempt++) {
      r.step(
        {
          title: `Giao lại #4 lần ${attempt}: vẫn lỗi`,
          note:
            attempt === 2 ? (
              <p>
                Hết visibility timeout, #4 hiện lại và được giao lần 2. Message hỏng thì giao bao nhiêu lần cũng hỏng. Nếu không có giới hạn,
                nó sẽ quay vòng mãi, chiếm worker và làm đầy log. Message kiểu này gọi là <b>poison message</b>.
              </p>
            ) : (
              <p>
                Lần nhận thứ {attempt}, đúng bằng <code>max_receive_count = {MAX_RECEIVE}</code>. Vẫn lỗi. Ở đây khoảng cách giữa các lần thử
                chính là visibility timeout; nhiều hệ thống tăng dần khoảng chờ (exponential backoff, ví dụ gọi{' '}
                <code>ChangeMessageVisibility</code> trên SQS, hoặc retry topic có delay với Kafka) để không dội lỗi liên tục.
              </p>
            ),
          code: 'consumer:@recv,@parse,@catch',
          log: log.warn(`#4 receiveCount=${attempt} → lỗi parse`),
        },
        () => {
          s.t = t0 + 1 + (attempt - 1) * (VIS + 1);
          expire(4);
          receive('C1', 4);
          s.c.C1 = { status: 'lỗi #4', tone: 'danger', task: `lần ${attempt}: parse lỗi, không ack` };
          s.active = ['C1', 'broker'];
        },
      );
    }
    r.step(
      {
        title: 'Quá max_receive_count: #4 chuyển sang DLQ',
        note: (
          <>
            <p>
              Hết timeout lần nữa. #4 đã được nhận {MAX_RECEIVE} lần mà không ai ack, nên broker <b>không</b> đưa nó về queue chính mà chuyển
              sang <b>dead-letter queue</b> <code>orders-dlq</code>. Queue chính thông thoáng trở lại.
            </p>
            <p>
              DLQ là "phòng cách ly": đặt cảnh báo khi DLQ có message, xem body để tìm bug, sửa xong thì <b>redrive</b> (đẩy lại vào queue
              chính) hoặc bỏ đi.
            </p>
          </>
        ),
        code: 'queue.conf:3-4',
        log: log.warn('broker: #4 receiveCount>3 → orders-dlq'),
      },
      () => {
        s.t = t0 + 1 + MAX_RECEIVE * (VIS + 1);
        s.inflight = s.inflight.filter((x) => x !== 4);
        s.dlq.push(4);
        s.meta[4].owner = null;
        s.c.C1 = { status: 'idle · chờ message', tone: 'muted', task: '' };
        s.active = ['dlq'];
      },
    );
  }

  const dups = s.charges.filter((c) => c.dup).length;
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Queue trống. Số lần trừ tiền: <b>{s.charges.length}</b>
            {dups ? (
              <>
                , trong đó <b>{dups}</b> lần bị lặp
              </>
            ) : (
              ', không lặp lần nào'
            )}
            {poison ? '; 1 message nằm trong DLQ chờ người xem.' : '.'}
          </p>
          <p>
            Ba ý chính: <b>ack sau khi xử lý</b> (để không mất việc), <b>visibility timeout</b> giao lại việc của consumer chết (nên có thể
            trùng), và <b>DLQ</b> chặn poison message. Thử tắt <b>Consumer idempotent</b> khi đang bật <b>Consumer sập</b> để thấy tiền bị trừ
            hai lần.
          </p>
        </>
      ),
      log: log.ok(`done: ${s.charges.length} charges, dup=${dups}, dlq=${s.dlq.length}`),
    },
    () => {
      s.pkt = null;
      s.active = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TW = 56;
const TH = 36;
const PKT_AT: Record<'prod' | CId, [number, number]> = { prod: [197, 200], C1: [650, 125], C2: [650, 305] };

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;

  const pos = (id: number): { x: number; y: number; vis: boolean } => {
    let i = s.queue.indexOf(id);
    if (i >= 0) return { x: 266 + i * 66, y: 162, vis: true };
    i = s.inflight.indexOf(id);
    if (i >= 0) return { x: 266 + i * 100, y: 264, vis: true };
    i = s.dlq.indexOf(id);
    if (i >= 0) return { x: 266 + i * 66, y: 470, vis: true };
    if (s.done.includes(id)) {
      return { x: 600, y: 252, vis: false };
    }
    return { x: 100, y: 230, vis: false };
  };

  return (
    <Stage label="Message queue: producer, broker, consumer">
      <Label x={20} y={30} size={16} weight={700}>
        Queue "orders" · at-least-once
      </Label>
      <Label x={20} y={52} size={14} tone="muted" mono>
        clock t = {s.t}s
      </Label>

      {/* Producer */}
      <Box x={20} y={140} w={160} h={130} title="Producer" sub="orders-api" tone="app" active={a.includes('prod')}>
        <text x={12} y={72} className="label" fontSize={13}>
          {s.prod}
        </text>
      </Box>
      <Wire from={[180, 205]} to={[210, 205]} tone="app" arrow="end" active={a.includes('prod')} />

      {/* Broker */}
      <Box x={210} y={68} w={420} h={322} title="Broker" sub="queue: orders" tone="kernel" active={a.includes('broker')} />
      <Label x={226} y={134} size={13} tone="muted">
        Đang chờ giao (visible)
      </Label>
      {Array.from({ length: 4 }).map((_, i) => (
        <rect
          key={i}
          x={266 + i * 66 - TW / 2}
          y={162 - TH / 2}
          width={TW}
          height={TH}
          rx={7}
          style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 3' }}
        />
      ))}
      <line x1={222} x2={618} y1={200} y2={200} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 4' }} />
      <Label x={226} y={224} size={13} tone="muted">
        In-flight: đã giao, đang ẩn, chờ ack
      </Label>
      <Label x={226} y={372} size={12} tone="muted" mono>
        đã ack & xoá: {s.done.length ? s.done.map((d) => `#${d}`).join(' ') : '—'}
      </Label>

      {/* DLQ */}
      <Box x={210} y={410} w={420} h={112} title="Dead-letter queue" sub="orders-dlq" tone="danger" dashed active={a.includes('dlq')} />
      <Wire from={[420, 390]} to={[420, 410]} tone="danger" arrow="end" dashed active={a.includes('dlq')} />
      {s.dlq.length === 0 && (
        <Label x={420} y={474} size={13} tone="muted" anchor="middle">
          (trống)
        </Label>
      )}

      {/* Consumers */}
      {(['C1', 'C2'] as CId[]).map((c, k) => {
        const y = k === 0 ? 60 : 240;
        const st = s.c[c];
        return (
          <g key={c}>
            <Wire from={[630, y + 65]} to={[670, y + 65]} tone={st.tone === 'danger' ? 'danger' : 'kernel'} arrow="both" active={a.includes(c)} />
            <Box x={670} y={y} w={270} h={150} title={`Consumer ${c}`} sub="worker" tone={st.tone} active={a.includes(c)} dashed={st.status === 'SẬP'}>
              <Pill x={12} y={52} text={st.status} tone={st.tone} solid={st.tone !== 'muted'} />
              <text x={12} y={100} className="label" fontSize={14}>
                {st.task}
              </text>
              <text x={12} y={124} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
                {inflightOf(s, c)}
              </text>
            </Box>
          </g>
        );
      })}

      {/* DB */}
      <Box x={670} y={406} w={270} h={116} title="DB: payments" sub={`processed_ids: {${s.processed.join(',')}}`} tone="hw" active={a.includes('db')}>
        {s.charges.map((ch, i) => (
          <Pill key={i} x={12 + i * 50} y={54} text={`#${ch.id}`} tone={ch.dup ? 'danger' : 'ok'} solid={ch.dup} />
        ))}
        <text x={12} y={100} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          mỗi ô = một lần trừ tiền{s.charges.some((c) => c.dup) ? ' · đỏ = trừ lặp' : ''}
        </text>
      </Box>

      {/* Message tokens */}
      {[1, 2, 3, 4].map((id) => {
        const p = pos(id);
        if (!p.vis) return null;
        const m = s.meta[id];
        const inF = s.inflight.includes(id);
        const inD = s.dlq.includes(id);
        const tone: Tone = inD ? 'danger' : inF ? 'kernel' : 'app';
        return (
          <Mover key={id} x={p.x} y={p.y} visible={p.vis}>
            <g className={`tone-${tone}`} opacity={inF ? 0.85 : 1}>
              <rect
                x={-TW / 2}
                y={-TH / 2}
                width={TW}
                height={TH}
                rx={7}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.8, strokeDasharray: inF ? '5 3' : undefined }}
              />
              <text x={0} y={-1} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
                #{id}
              </text>
              <text x={0} y={12} textAnchor="middle" fontSize={9.5} className="mono" style={{ fill: 'var(--muted)' }}>
                nhận {m.tries}/{MAX_RECEIVE}
              </text>
            </g>
            {inF && m.owner && (
              <text x={0} y={TH / 2 + 16} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
                {m.owner} · còn {Math.max(0, m.until - s.t)}s
              </text>
            )}
          </Mover>
        );
      })}

      {s.pkt && (
        <Packet key={s.pkt.key} x={PKT_AT[s.pkt.at][0]} y={PKT_AT[s.pkt.at][1]} layers={[{ text: s.pkt.text, tone: s.pkt.tone }]} />
      )}
    </Stage>
  );
}

function inflightOf(s: S, c: CId) {
  const mine = s.inflight.filter((id) => s.meta[id].owner === c);
  return mine.length ? `đang giữ: ${mine.map((id) => `#${id}`).join(', ')}` : '';
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần message queue?</h2>
      <p>
        Khi một request kéo theo việc chậm hoặc dễ lỗi (gửi email, trừ tiền, resize ảnh, gọi API đối tác), làm ngay trong request khiến người
        dùng phải chờ, và nếu dịch vụ phía sau chết thì request cũng lỗi theo. Queue cho phép <b>tách</b> hai phần: API chỉ cần ghi việc
        vào queue rồi trả lời; worker xử lý sau, tự thử lại khi lỗi, và có thể tăng số worker khi việc dồn nhiều.
      </p>
      <ul>
        <li>
          <b>Hấp thụ đột biến</b>: 10.000 đơn trong 1 phút thì queue dài ra, worker vẫn xử lý đều tay (xem{' '}
          <a href="#/lesson/backpressure">Backpressure</a>).
        </li>
        <li>
          <b>Cô lập lỗi</b>: cổng thanh toán chết 5 phút, message nằm chờ, không mất đơn.
        </li>
        <li>
          <b>Mở rộng ngang</b>: nhiều consumer cùng đọc một queue (competing consumers).
        </li>
      </ul>

      <h2>Vòng đời một message</h2>
      <table>
        <thead>
          <tr>
            <th>Trạng thái</th>
            <th>Ý nghĩa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Visible</td>
            <td>Nằm trong queue, consumer nào gọi receive cũng có thể nhận.</td>
          </tr>
          <tr>
            <td>In-flight</td>
            <td>Đã giao cho một consumer, bị ẩn trong visibility timeout. Chưa bị xoá.</td>
          </tr>
          <tr>
            <td>Deleted</td>
            <td>Consumer đã ack. Broker xoá hẳn.</td>
          </tr>
          <tr>
            <td>Visible lại</td>
            <td>Hết timeout mà không có ack (consumer chết, treo, hoặc lỗi). Sẽ được giao lần nữa.</td>
          </tr>
          <tr>
            <td>Dead-letter</td>
            <td>Đã nhận quá max_receive_count lần. Chuyển sang DLQ để người xem xét.</td>
          </tr>
        </tbody>
      </table>

      <h2>Các mức đảm bảo giao hàng</h2>
      <ul>
        <li>
          <b>At-most-once</b>: ack trước rồi mới xử lý. Consumer chết giữa chừng thì mất việc. Chỉ hợp với dữ liệu không quan trọng (metric,
          log).
        </li>
        <li>
          <b>At-least-once</b>: xử lý xong mới ack (bài này). Không mất, nhưng có thể trùng. Đây là cách dùng đúng của SQS và RabbitMQ (manual
          ack). Với Kafka, mặc định <code>enable.auto.commit=true</code> commit offset theo chu kỳ (5 giây) trong lúc poll: xử lý đồng
          bộ trong vòng poll thì vẫn là at-least-once (chết thì xử lý lại tối đa vài giây message), nhưng nếu đẩy message sang thread khác xử
          lý thì offset có thể được commit trước khi xử lý xong và chết là <b>mất</b>. An toàn nhất: tắt auto commit, commit sau khi xử lý.
        </li>
        <li>
          <b>Exactly-once</b>: không broker nào giao "đúng một lần" tới một hệ thống bên ngoài. Thực tế là at-least-once + consumer
          idempotent (dedup theo id, upsert, hoặc ghi offset cùng transaction với dữ liệu). Kafka transactions (idempotent producer +{' '}
          <code>isolation.level=read_committed</code>) cho exactly-once chỉ trong luồng <i>Kafka → xử lý → Kafka</i>, không bao được DB hay API
          ngoài.
        </li>
      </ul>

      <h2>SQS, RabbitMQ, Kafka: ack và giao lại khác nhau thế nào</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Amazon SQS</th>
            <th>RabbitMQ</th>
            <th>Kafka</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Xác nhận</td>
            <td>
              <code>DeleteMessage(receiptHandle)</code>
            </td>
            <td>
              <code>basic.ack</code> theo delivery tag trên channel
            </td>
            <td>Commit offset của cả partition (không ack từng message)</td>
          </tr>
          <tr>
            <td>Khi nào giao lại</td>
            <td>Hết visibility timeout (mặc định 30s, tối đa 12h)</td>
            <td>
              Channel/connection đóng (consumer chết), <code>nack</code> với <code>requeue=true</code>, hoặc quá{' '}
              <code>consumer_timeout</code> (mặc định 30 phút). Không có visibility timeout.
            </td>
            <td>Sau rebalance/khởi động lại, đọc tiếp từ offset đã commit</td>
          </tr>
          <tr>
            <td>Giới hạn số lần &amp; DLQ</td>
            <td>
              Redrive policy <code>maxReceiveCount</code> → DLQ
            </td>
            <td>
              Dead-letter exchange; quorum queue có <code>delivery-limit</code> (RabbitMQ 4.x mặc định 20)
            </td>
            <td>Không có sẵn; app tự đẩy sang retry topic / DLT (Spring Kafka, Kafka Connect hỗ trợ)</td>
          </tr>
          <tr>
            <td>Thứ tự</td>
            <td>Standard: không đảm bảo; FIFO: theo MessageGroupId</td>
            <td>Theo queue, nhưng giao lại và nhiều consumer làm lệch thứ tự</td>
            <td>Chặt chẽ trong một partition; poison message chặn cả partition</td>
          </tr>
        </tbody>
      </table>
      <p>
        Chi tiết từng broker: <a href="#/lesson/rabbitmq">RabbitMQ</a>, <a href="#/lesson/kafka">Kafka</a>.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Visibility timeout ngắn hơn thời gian xử lý</b>: message hiện lại trong khi consumer đầu vẫn đang chạy, hai consumer cùng xử lý
          một việc. Đặt timeout dài hơn p99 thời gian xử lý, hoặc gia hạn (<code>ChangeMessageVisibility</code>) định kỳ khi việc dài.
        </li>
        <li>
          <b>Dedup theo MessageId của broker</b>: producer retry sau timeout tạo message mới với MessageId mới. Dedup theo id nghiệp vụ hoặc
          event id do producer sinh ra (xem <a href="#/lesson/idempotency-key">Idempotency key</a>).
        </li>
        <li>
          <b>Side effect nằm ngoài DB</b>: gọi cổng thanh toán, gửi email thì bảng <code>processed_ids</code> không cứu được (gọi API xong rồi
          chết trước commit). Truyền idempotency key cho bên kia, hoặc ghi trạng thái "đang gửi" và đối soát.
        </li>
        <li>
          <b>RabbitMQ nack + requeue cho lỗi vĩnh viễn</b>: message quay lại ngay lập tức, tạo vòng lặp nóng 100% CPU. Lỗi không sửa được thì{' '}
          <code>nack(requeue=false)</code> để vào DLX; lỗi tạm thời thì retry có delay.
        </li>
        <li>
          <b>Prefetch quá lớn</b>: RabbitMQ đẩy hàng nghìn message vào một consumer (<code>basic.qos</code> không đặt), consumer khác ngồi chơi,
          và khi consumer đó chết thì cả đống bị giao lại. Bắt đầu với prefetch 10–50.
        </li>
        <li>
          <b>Dedup bằng cách "kiểm tra rồi ghi" ở hai bước riêng</b>: hai consumer cùng kiểm tra thấy chưa có, cùng ghi. Phải dùng ràng buộc
          unique trong DB hoặc làm trong cùng transaction.
        </li>
        <li>
          <b>Không có DLQ</b>: một poison message quay vòng vô hạn, hoặc (với queue có thứ tự như Kafka partition) chặn mọi message phía sau.
        </li>
        <li>
          <b>Ghi DB rồi send message ở hai bước</b>: crash ở giữa thì mất sự kiện. Xem <a href="#/lesson/transactional-outbox">Transactional
          outbox</a>.
        </li>
      </ul>

      <h2>Quan sát trong thực tế</h2>
      <pre>
        <code>{`# RabbitMQ: số message ready / unacked của từng queue
rabbitmqctl list_queues name messages_ready messages_unacknowledged

# RabbitMQ: gắn DLX + giới hạn số lần giao cho quorum queue "orders"
rabbitmqctl set_policy orders-dlx "^orders$" \\
  '{"dead-letter-exchange":"orders.dlx","delivery-limit":3}' --apply-to queues

# AWS SQS: độ dài queue (visible / in-flight)
aws sqs get-queue-attributes --queue-url $Q \\
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible

# AWS SQS: visibility 30s + redrive sang DLQ sau 3 lần (attrs.json chứa RedrivePolicy)
aws sqs set-queue-attributes --queue-url $Q --attributes file://attrs.json

# AWS SQS: sửa bug xong, đẩy message từ DLQ về queue gốc
aws sqs start-message-move-task --source-arn $DLQ_ARN

# Kafka: consumer group đang trễ (lag) bao nhiêu
kafka-consumer-groups.sh --bootstrap-server :9092 --describe --group payments`}</code>
      </pre>
      <p>
        Metric nên có cảnh báo: độ dài queue và tuổi message cũ nhất (SQS <code>ApproximateAgeOfOldestMessage</code>, Kafka consumer lag), số
        message trong DLQ &gt; 0, và tỉ lệ message bị giao lại (RabbitMQ <code>redeliver</code>).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'message-queue',
  section: 'dist',
  order: 602,
  title: 'Message queue',
  short: 'Message queue',
  summary: 'Producer, consumer, ack, retry và dead-letter queue. Đảm bảo at-least-once.',
  level: 'Middle',
  code: [
    { name: 'consumer', lang: 'go', source: '', variants: CONSUMER, caption: 'Worker: nhận, xử lý, ack' },
    { name: 'producer', lang: 'go', source: '', variants: PRODUCER, caption: 'API gửi việc vào queue' },
    { name: 'queue.conf', lang: 'text', source: QUEUE_CFG, caption: 'Cấu hình queue trên broker' },
  ],
  inputs: [
    { key: 'crash', label: 'Consumer C1 sập trước khi ack', type: 'toggle', hint: 'Message được giao lại sau visibility timeout' },
    { key: 'poison', label: 'Có poison message (#4 hỏng)', type: 'toggle', hint: 'Lỗi mãi, cuối cùng vào DLQ' },
    { key: 'idem', label: 'Consumer idempotent (dedup theo id)', type: 'toggle', hint: 'Tắt đi để thấy xử lý trùng' },
  ],
  defaults: { crash: true, poison: true, idem: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Message đang chờ / producer' },
    { tone: 'kernel', label: 'Broker · message in-flight (ẩn)' },
    { tone: 'ok', label: 'Ack / xử lý thành công' },
    { tone: 'danger', label: 'Sập · lỗi · DLQ · trừ tiền lặp' },
    { tone: 'hw', label: 'Database' },
  ],
};

export default lesson;
