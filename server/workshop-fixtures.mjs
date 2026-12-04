import { DatabaseSync, constants } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbNew = () => { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys=ON'); return db; };
const metric = (id, title, metrics) => ({ id, title, kind: 'metrics', metrics });
const table = (id, title, columns, rows) => ({ id, title, kind: 'table', columns, rows });
const log = (id, title, text) => ({ id, title, kind: 'log', text });
const check = (id, label, passed, detail) => ({ id, label, passed: Boolean(passed), detail });
const result = (checks, evidence, context = {}, feedback) => ({ checks, evidence, context, feedback: feedback ?? (checks.every((c) => c.passed) ? 'Các kiểm chứng của lần chạy đã đạt. Đọc bằng chứng, ghi lại đánh đổi rồi hoàn tất hồ sơ.' : 'Lần chạy đã chỉ ra điều còn thiếu. Đọc kiểm chứng chưa đạt và sửa phương án để thử lại.') });
const round = (n) => Math.round(n * 1000) / 1000;
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const SQL_FUNCTIONS=new Set(['abs','avg','ceil','ceiling','coalesce','count','date','datetime','floor','ifnull','instr','julianday','length','like','likelihood','likely','lower','ltrim','max','min','mod','nullif','round','rtrim','sign','strftime','substr','substring','sum','total','trim','typeof','unicode','unixepoch','unlikely','upper']);

function ordersFixture(count) {
  const db = dbNew();
  db.exec('CREATE TABLE orders(id INTEGER PRIMARY KEY,tenant_id INTEGER NOT NULL,status TEXT NOT NULL,total_cents INTEGER NOT NULL,created_at TEXT NOT NULL)');
  const insert = db.prepare('INSERT INTO orders VALUES(?,?,?,?,?)');
  db.exec('BEGIN');
  for (let i = 1; i <= count; i++) insert.run(i, i % 23 + 1, i % 4 === 0 ? 'pending' : 'paid', (i * 971) % 500_000, new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString());
  db.exec('COMMIT');
  return db;
}

// Giới hạn SQLite cho truy vấn của người học (đặt sau khi seed fixture): chuỗi/blob, độ dài SQL, độ sâu biểu thức, số cột…
const SQL_LIMITS={length:100_000,sqlLength:10_000,column:64,exprDepth:100,compoundSelect:10,vdbeOp:50_000,functionArg:8,attach:0,likePatternLength:500,variableNumber:50,triggerDepth:1};
const MAX_RESULT_CHARS=2_000_000,MAX_CELL_CHARS=200;
const clipCell=(v)=>typeof v==='string'&&v.length>MAX_CELL_CHARS?v.slice(0,MAX_CELL_CHARS)+'…':v;
function applyLimits(db){if(db.limits)for(const [key,value] of Object.entries(SQL_LIMITS))if(key in db.limits)db.limits[key]=value;}

function sql(input) {
  const count=Number(input.dataSize),db = ordersFixture(count);
  try {
    if(typeof input.query!=='string'||input.query.length>4000||typeof (input.indexes??'')!=='string'||(input.indexes??'').length>1000)throw new Error('Truy vấn hoặc phần CREATE INDEX quá dài.');
    applyLimits(db);
    const indexes = (input.indexes ?? '').split(';').map((s) => s.trim()).filter(Boolean);
    if (indexes.length > 3 || indexes.some((s) => !/^CREATE\s+(?:UNIQUE\s+)?INDEX\s+[a-zA-Z_][\w]{0,48}\s+ON\s+orders\s*\(\s*(?:id|tenant_id|status|total_cents|created_at)(?:\s+(?:ASC|DESC))?(?:\s*,\s*(?:id|tenant_id|status|total_cents|created_at)(?:\s+(?:ASC|DESC))?)*\s*\)$/i.test(s))) throw new Error('Chỉ nhận tối đa 3 CREATE INDEX trên các cột của orders; không nhận biểu thức, câu lệnh khác hoặc chỉ mục từng phần.');
    for (const index of indexes) db.exec(index);
    const query = input.query.trim().replace(/;\s*$/, '');
    if (!/^(SELECT|WITH)\b/i.test(query) || /;|\|\|/.test(query) || /\b(attach|detach|pragma|load_extension|readfile|writefile|randomblob|zeroblob|printf|format|group_concat|insert|update|delete|drop|alter|create|replace|vacuum)\b/i.test(query)) throw new Error('Nhập một SELECT/WITH chỉ đọc; không dùng câu lệnh nối, PRAGMA, tệp, extension hay hàm cấp phát chuỗi/blob lớn.');
    const expected = db.prepare("SELECT id,total_cents,created_at FROM orders WHERE tenant_id=7 AND status='paid' ORDER BY created_at DESC,id DESC LIMIT 20").all();
    if(typeof db.setAuthorizer==='function'){
      db.setAuthorizer((operation,arg1,arg2)=>{
        if(operation===constants.SQLITE_FUNCTION)return SQL_FUNCTIONS.has(String(arg2??arg1).toLowerCase())?constants.SQLITE_OK:constants.SQLITE_DENY;
        return [constants.SQLITE_READ,constants.SQLITE_SELECT,constants.SQLITE_RECURSIVE].includes(operation)?constants.SQLITE_OK:constants.SQLITE_DENY;
      });
    }else{
      // Older supported Node releases lack setAuthorizer. Use a stricter lexical fallback
      // rather than silently permitting arbitrary SQLite functions on those runtimes.
      const keywords=new Set(['in','exists','as','over','filter','values','select','with','by','case','not','on','and','or','when','then','else','distinct','all','cast']);
      const lexical=query.replace(/'(?:''|[^'])*'/g,"''").replace(/--[^\r\n]*/g,' ').replace(/\/\*[\s\S]*?\*\//g,' ');
      for(const match of lexical.matchAll(/(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_]\w*))\s*\(/g)){
        const name=(match[1]??match[2]??match[3]??match[4]).toLowerCase();
        if(!SQL_FUNCTIONS.has(name)&&!keywords.has(name))throw new Error(`Hàm/cấu trúc ${name} chưa được hỗ trợ bởi SQL sandbox của runtime này.`);
      }
    }
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + query).all();
    const stmt = db.prepare(query), rows = [];
    const started = performance.now();
    let chars=0;
    for (const row of stmt.iterate()) {
      if (rows.length === 1000) throw new Error('Kết quả vượt giới hạn 1.000 dòng. Thêm LIMIT phù hợp.');
      for (const v of Object.values(row)) chars += typeof v === 'string' ? v.length : v instanceof Uint8Array ? v.byteLength : 8;
      if (chars > MAX_RESULT_CHARS) throw new Error('Kết quả vượt giới hạn kích thước (2 triệu ký tự). Chọn ít cột hơn hoặc thêm LIMIT.');
      rows.push({ ...row });
    }
    const elapsed = performance.now() - started;
    const plans = plan.map((p) => p.detail).join('\n');
    const correct = JSON.stringify(rows) === JSON.stringify(expected.map((r) => ({ ...r })));
    const indexedSearch=/\bSEARCH\s+\S+\s+USING\b/i.test(plans)&&!/\bSCAN\s+(?!CONSTANT\b)/i.test(plans);
    const checks = [check('result', 'Đúng 20 đơn, tenant, cột và thứ tự', correct, correct ? 'Kết quả trùng bộ đối chứng.' : `Nhận ${rows.length} dòng. Kiểm tra tenant_id=7, status=paid, cột và ORDER BY.`), check('search', 'SEARCH bằng chỉ mục, tránh quét toàn orders', indexedSearch, plans), check('sort', 'Không có B-tree sắp xếp tạm', !/TEMP B-TREE/i.test(plans), 'Đối chiếu thứ tự cột chỉ mục với WHERE và ORDER BY.')];
    return result(checks, [log('plan','EXPLAIN QUERY PLAN',plans),metric('timing','Lần thực thi trên fixture',[{label:'Thời gian query (không gồm seed / tạo index)',value:round(elapsed),unit:'ms'},{label:'Dòng nguồn',value:count},{label:'Dòng kết quả',value:rows.length},{label:'Chỉ mục đã tạo',value:indexes.length}]),table('rows','Kết quả (tối đa 40 dòng hiển thị)',rows.length ? Object.keys(rows[0]).map(clipCell) : ['id','total_cents','created_at'],rows.slice(0,40).map((r)=>Object.values(r).map((v)=>v instanceof Uint8Array?`<blob ${v.byteLength} bytes>`:clipCell(v)))),log('sql','SQL đã thực thi',[...indexes.map((s)=>s+';'),query+';'].join('\n'))]);
  } catch (error) {
    return result([check('result','Truy vấn hợp lệ và trả đúng kết quả',false),check('search','SEARCH bằng chỉ mục',false),check('sort','Không có B-tree sắp xếp tạm',false)],[log('query-error','SQLite / giới hạn truy vấn',error.message)],{},'Truy vấn chưa chạy được. Chi tiết lỗi được lưu như một lần thử; sửa SQL rồi chạy lại.');
  } finally { db.close(); }
}

async function partner(input) {
  const db = dbNew(), statuses = [], secret = 'fixture-partner-secret';
  db.exec("CREATE TABLE balances(tenant TEXT PRIMARY KEY,amount INTEGER); INSERT INTO balances VALUES('A',0),('B',0); CREATE TABLE seen(key TEXT PRIMARY KEY); CREATE TABLE ledger(tenant TEXT,event_id TEXT,amount INTEGER); CREATE TABLE payments(tenant TEXT PRIMARY KEY,status TEXT); INSERT INTO payments VALUES('A','pending'),('B','pending')");
  const sign = (body) => crypto.createHmac('sha256',secret).update(body).digest('hex');
  async function receive(req, crash = false) {
    const raw = await req.text(), got = req.headers.get('x-signature') ?? '', expected = sign(raw);
    if (input.signature === 'hmac' && (got.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(got),Buffer.from(expected)))) return new Response('invalid signature',{status:401});
    const event = JSON.parse(raw), key = input.dedupe === 'tenant-event' ? event.tenant+':'+event.id : event.id;
    if (input.dedupe !== 'none' && db.prepare('SELECT 1 FROM seen WHERE key=?').get(key)) return new Response('duplicate',{status:200});
    if (input.atomic) db.exec('BEGIN');
    try {
      if (event.status === 'captured') {
        db.prepare('UPDATE balances SET amount=amount+? WHERE tenant=?').run(event.amount,event.tenant);
        if (crash) throw new Error('Injected crash after balance update');
        db.prepare('INSERT INTO ledger VALUES(?,?,?)').run(event.tenant,event.id,event.amount);
      }
      if (input.late !== 'monotonic' || event.status === 'captured') db.prepare('UPDATE payments SET status=? WHERE tenant=?').run(event.status,event.tenant);
      if (input.dedupe !== 'none') db.prepare('INSERT INTO seen VALUES(?)').run(key);
      if (input.atomic) db.exec('COMMIT');
      return new Response('accepted',{status:200});
    } catch (error) { if (input.atomic) db.exec('ROLLBACK'); return new Response(error.message,{status:503}); }
  }
  async function send(label,event,{tampered=false,crash=false}={}) {
    const raw = JSON.stringify(event), response = await receive(new Request('https://fixture.invalid/webhook',{method:'POST',headers:{'x-signature':tampered?'0'.repeat(64):sign(raw)},body:raw}),crash);
    statuses.push([label,event.tenant,event.id,response.status,await response.text()]); return response.status;
  }
  try {
    const first = {tenant:'A',id:'evt-1',status:'captured',amount:100};
    await send('hợp lệ',first);await send('gửi lặp',first);await send('tenant khác',{...first,tenant:'B',amount:200});
    await send('đến trễ',{tenant:'A',id:'evt-0',status:'pending',amount:0});
    const lateState = db.prepare("SELECT status FROM payments WHERE tenant='A'").get().status;
    const invalid = await send('payload bị sửa',{...first,id:'evt-forged',amount:999},{tampered:true});
    await send('crash sau balance',{...first,id:'evt-2',amount:50},{crash:true});await send('retry sau crash',{...first,id:'evt-2',amount:50});
    const balances = db.prepare('SELECT * FROM balances ORDER BY tenant').all(),ledger=db.prepare('SELECT * FROM ledger').all();
    const checks=[check('signature','Từ chối payload bị sửa',invalid===401,`HTTP ${invalid}`),check('dedupe','Đúng tiền từng tenant khi gửi lặp',balances[0].amount===150&&balances[1].amount===200,balances.map((r)=>`${r.tenant}=${r.amount}`).join(', ')),check('atomic','Crash/retry giữ ledger và balance nhất quán',ledger.length===3&&ledger.reduce((s,r)=>s+r.amount,0)===350&&balances.reduce((s,r)=>s+r.amount,0)===350,`${ledger.length} ledger; tổng kỳ vọng 350`),check('late','Không hạ captured về pending',lateState==='captured',`Sau sự kiện trễ: ${lateState}`)];
    return result(checks,[table('requests','Request fixture thực thi',['Ca','Tenant','Event','HTTP','Response'],statuses),table('balances','Số dư SQLite',['Tenant','Amount'],balances.map(Object.values)),table('ledger','Ledger đã commit',['Tenant','Event','Amount'],ledger.map(Object.values))]);
  } finally {db.close();}
}

function benchmark(input) {
  const count=input.requests, products=Array.from({length:12000},(_,id)=>({id,price:id*17+100}));
  const ids=Array.from({length:count},(_,i)=>(i*97+113)%12000);
  function run(candidate) {
    const items=products.map((p)=>({...p})), byId=candidate&&input.lookup==='index'?new Map(items.map((p)=>[p.id,p])):null, cache=new Map();
    let visited=byId?items.length:0,checksum=0;
    for(let i=0;i<ids.length;i++){
      const id=ids[i];
      // Every id is requested twice across a controlled update to exercise invalidation.
      for(let pass=0;pass<2;pass++){
        if(pass===1){items[id].price+=7;if(candidate&&input.cache==='invalidate')cache.delete(id);}
        let price;
        if(candidate&&cache.has(id))price=cache.get(id);
        else {let p;if(byId){p=byId.get(id);visited++;}else{for(const item of items){visited++;if(item.id===id){p=item;break;}}}price=p.price;if(candidate)cache.set(id,price);}
        checksum+=price;
      }
    }
    return {visited,checksum};
  }
  run(false);run(true);
  const samples=[];let baseline,candidate;
  for(let i=0;i<5;i++){
    const first=i%2===0?false:true, measured={};
    for(const option of [first,!first]){const t=performance.now(),value=run(option);measured[option?'candidate':'baseline']={...value,ms:performance.now()-t};}
    baseline=measured.baseline;candidate=measured.candidate;
    samples.push([i+1,round(baseline.ms),round(candidate.ms),baseline.visited,candidate.visited,baseline.checksum===candidate.checksum?'khớp':'khác']);
  }
  const checks=[check('correct','Checksum khớp qua cập nhật giá',baseline.checksum===candidate.checksum,`baseline=${baseline.checksum}; candidate=${candidate.checksum}`),check('work','Giảm lượng phần tử được duyệt',candidate.visited<baseline.visited,`${baseline.visited} → ${candidate.visited}`),check('measure','Cùng workload, warm-up và 5 vòng',samples.length===5,`${count} id × 2 lượt đọc/vòng; đảo thứ tự chạy để giảm thiên lệch.`)];
  return result(checks,[table('samples','Wall-clock thực đo; mỗi vòng có cùng fixture',['Vòng','Baseline ms','Candidate ms','Phần tử baseline','Phần tử candidate','Checksum'],samples),metric('medians','Trung vị 5 vòng',[{label:'Baseline',value:median(samples.map((s)=>s[1])),unit:'ms'},{label:'Candidate',value:median(samples.map((s)=>s[2])),unit:'ms'},{label:'Lượt đọc mỗi vòng',value:count*2}]),log('limits','Cách đọc số đo','Đây là workload JavaScript trên dữ liệu trong bộ nhớ, không phải endpoint network. Thời gian nhỏ có thể nhiễu; so sánh cả checksum và lượng công việc. Không dùng số này để dự đoán p95 production.')]);
}

function observability(action,input,context) {
  if(action==='diagnose'){
    const last=context.instrumentation;
    if(!last)return result([check('logs','Có structured log request lỗi',false),check('metrics','Có metrics duration/error',false),check('trace','Có trace database',false),check('diagnosis','Chẩn đoán từ bằng chứng',false)],[log('missing','Chưa có tín hiệu','Gắn instrumentation và chạy request trước khi chẩn đoán.')],context);
    const checks=[check('logs','Có structured log nối được request lỗi',last.logs),check('metrics','Có metrics duration/error',last.histogram),check('trace','Có trace nối request và database',last.traces),check('diagnosis','Chẩn đoán đúng và giới hạn cardinality',input.bottleneck==='database'&&last.series<=input.maxSeries&&input.maxSeries<=10,`${last.series} route labels / ngân sách ${input.maxSeries}; cần chỉ ra công việc database từ trace.`)];
    return result(checks,[log('diagnosis','Kết luận đã nộp',`Thành phần: ${input.bottleneck}\nRoute labels: ${last.series}\nNgân sách: ${input.maxSeries}\nTín hiệu hiện có: logs=${last.logs}; metrics=${last.histogram}; traces=${last.traces}`)],context);
  }
  const db=dbNew(), logs=[],spans=[],durations=[],labels=new Set();
  try{
    db.exec('CREATE TABLE details(id INTEGER PRIMARY KEY, order_id INTEGER, body TEXT)');const insert=db.prepare('INSERT INTO details VALUES(?,?,?)');db.exec('BEGIN');for(let i=0;i<5000;i++)insert.run(i,i%40,'fixture-'+i);db.exec('COMMIT');
    let errors=0;
    for(let i=0;i<40;i++){
      const requestId=`req-${String(i+1).padStart(3,'0')}`,start=performance.now(),slow=i%5===0,dbStart=performance.now(),queryCount=slow?20:1;
      for(let q=0;q<queryCount;q++)db.prepare('SELECT SUM(length(body)) AS bytes FROM details WHERE order_id=?').get(i);
      const dbMs=performance.now()-dbStart,status=i===13||i===27?503:200,duration=performance.now()-start;
      if(status!==200)errors++;durations.push(duration);labels.add(input.labels==='template'?'/orders/:id':`/orders/${i+1}`);
      if(input.logs)logs.push([requestId,status,status===503?'upstream_pool_exhausted':'',round(duration)]);
      if(input.traces)spans.push([requestId,'app → database',queryCount,round(dbMs),round(duration)]);
    }
    const evidence=[];
    if(input.logs)evidence.push(table('logs','Structured logs',['request_id','status','error','duration_ms'],logs));
    if(input.histogram){const sorted=[...durations].sort((a,b)=>a-b);evidence.push(metric('metrics','Metrics từ 40 request thực thi',[{label:'Requests',value:40},{label:'Errors',value:errors},{label:'Duration p50 (fixture)',value:round(sorted[19]),unit:'ms'},{label:'Duration p95 (fixture)',value:round(sorted[37]),unit:'ms'},{label:'Route label series',value:labels.size}]));}
    if(input.traces)evidence.push(table('traces','Trace spans; so sánh query_count với duration',['request_id','span','query_count','database_ms','app_ms'],spans));
    if(!evidence.length)evidence.push(log('silent','Chưa thu được tín hiệu','Request đã chạy nhưng instrumentation chưa xuất log, metrics hay trace.'));
    const next={...context,instrumentation:{logs:input.logs,histogram:input.histogram,traces:input.traces,series:labels.size}};
    return result([check('logs','Có structured log nối được request lỗi',input.logs),check('metrics','Có metrics duration/error',input.histogram),check('trace','Có trace nối request và database',input.traces),check('diagnosis','Chẩn đoán từ bằng chứng và ngân sách cardinality',false,'Đọc tín hiệu rồi dùng hành động Chẩn đoán.')],evidence,next,'Đã chạy workload và lưu các tín hiệu bạn bật. Đối chiếu query_count, lỗi và số route labels trước khi gửi chẩn đoán.');
  }finally{db.close();}
}

function faults(input) {
  const cases=[], all={conserved:true,once:true,outbox:true,valid:true};
  for(const scenario of ['after-debit','after-commit','duplicate']){
    const db=dbNew(),sent=[];
    db.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY,balance INTEGER); INSERT INTO accounts VALUES('A',1000),('B',1000); CREATE TABLE ledger(id TEXT,amount INTEGER); CREATE TABLE outbox(id TEXT PRIMARY KEY,body TEXT)");
    function transfer(crash){
      if(input.idempotency&&db.prepare("SELECT 1 FROM ledger WHERE id='transfer-1'").get())return;
      if(input.transaction)db.exec('BEGIN');let committed=false;
      try{
        db.prepare("UPDATE accounts SET balance=balance-250 WHERE id='A'").run();if(crash==='after-debit')throw new Error('crash after debit');
        db.prepare("UPDATE accounts SET balance=balance+250 WHERE id='B'").run();db.prepare("INSERT INTO ledger VALUES('transfer-1',250)").run();
        if(input.delivery==='outbox')db.prepare("INSERT OR IGNORE INTO outbox VALUES('transfer-1','transfer.completed')").run();
        if(input.transaction)db.exec('COMMIT');committed=true;
        if(crash==='after-commit')throw new Error('crash after commit');
        if(input.delivery==='direct')sent.push('transfer-1');
      }catch(error){if(input.transaction&&!committed)db.exec('ROLLBACK');}
    }
    transfer(scenario==='duplicate'?null:scenario);transfer(null);
    const accounts=db.prepare('SELECT * FROM accounts ORDER BY id').all(),count=db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n,events=input.delivery==='outbox'?db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n:sent.length;
    all.conserved&&=accounts.reduce((s,r)=>s+r.balance,0)===2000;all.once&&=accounts[0].balance===750&&accounts[1].balance===1250&&count===1;all.outbox&&=events===1;all.valid&&=accounts.every((r)=>r.balance>=0)&&accounts[0].balance===1000-count*250&&accounts[1].balance===1000+count*250;
    cases.push([scenario,accounts[0].balance,accounts[1].balance,count,events,accounts.reduce((s,r)=>s+r.balance,0)]);db.close();
  }
  return result([check('conserved','Bảo toàn tổng tiền khi crash',all.conserved),check('once','Retry/gửi lặp chỉ chuyển một lần',all.once),check('outbox','Commit luôn có một sự kiện bền vững',all.outbox),check('valid','Không âm và ledger khớp số dư',all.valid)],[table('fault-matrix','Kết quả SQLite từng điểm tiêm lỗi',['Điểm lỗi','A','B','Ledger','Sự kiện','Tổng tiền'],cases),log('invariants','Bất biến kiểm chứng','Ban đầu A=1000, B=1000. Sau đúng một lần chuyển: A=750, B=1250, tổng=2000, một ledger và một sự kiện. Crash được tiêm sau debit hoặc sau commit trước phát sự kiện.')]);
}

function migration(input) {
  const db=dbNew(),timeline=[];
  try{
    db.exec('CREATE TABLE orders(id INTEGER PRIMARY KEY,amount_cents INTEGER NOT NULL)');const insert=db.prepare('INSERT INTO orders VALUES(?,?)');db.exec('BEGIN');for(let i=1;i<=1200;i++)insert.run(i,i*13);db.exec('COMMIT');
    if(input.strategy==='rename')db.exec('ALTER TABLE orders RENAME COLUMN amount_cents TO amount_minor; ALTER TABLE orders ADD COLUMN currency TEXT');
    else db.exec('ALTER TABLE orders ADD COLUMN amount_minor INTEGER; ALTER TABLE orders ADD COLUMN currency TEXT');
    timeline.push(['schema',input.strategy==='expand'?'Đã thêm cột, giữ amount_cents':'Đã đổi tên amount_cents']);
    let writerCompatible=true,batches=0;
    if(input.strategy==='expand'){
      for(let cursor=0;cursor<1200;cursor+=input.batchSize){
        db.prepare("UPDATE orders SET amount_minor=amount_cents,currency='VND' WHERE id>? AND id<=?").run(cursor,Math.min(1200,cursor+input.batchSize));batches++;
        if(cursor===0){for(let id=1201;id<=1225;id++){if(input.dualWrite)db.prepare("INSERT INTO orders VALUES(?,?,?,'VND')").run(id,id*13,id*13);else db.prepare('INSERT INTO orders(id,amount_cents) VALUES(?,?)').run(id,id*13);}timeline.push(['writer','25 đơn mới sau watermark #1200']);}
      }
      if(input.catchup){const changed=db.prepare("UPDATE orders SET amount_minor=amount_cents,currency='VND' WHERE amount_minor IS NULL OR currency IS NULL").run().changes;timeline.push(['catchup',`${changed} bản ghi được quét bù`]);}
    }else{
      try{db.prepare('INSERT INTO orders(id,amount_cents) VALUES(1201,15613)').run();}catch(error){writerCompatible=false;timeline.push(['writer lỗi',error.message]);}
    }
    // Verify legacy-writer compatibility independently of the optional rollback action.
    try{
      db.exec('SAVEPOINT legacy_writer_probe');db.prepare('INSERT INTO orders(id,amount_cents) VALUES(99998,888)').run();
      writerCompatible&&=db.prepare('SELECT amount_cents FROM orders WHERE id=99998').get().amount_cents===888;
      db.exec('ROLLBACK TO legacy_writer_probe; RELEASE legacy_writer_probe');timeline.push(['legacy writer sau backfill','INSERT/SELECT cột cũ đã chạy thành công; probe được quay lui.']);
    }catch(error){writerCompatible=false;try{db.exec('ROLLBACK TO legacy_writer_probe; RELEASE legacy_writer_probe');}catch{}timeline.push(['legacy writer sau backfill lỗi',error.message]);}
    let rollbackOk=false;
    if(input.rollback){try{db.exec('SAVEPOINT rollback_probe');db.prepare('INSERT INTO orders(id,amount_cents) VALUES(99999,777)').run();rollbackOk=db.prepare('SELECT amount_cents FROM orders WHERE id=99999').get().amount_cents===777;db.exec('ROLLBACK TO rollback_probe; RELEASE rollback_probe');timeline.push(['rollback',rollbackOk?'Writer cũ đã ghi và đọc đúng trong probe':'Không ghi được']);}catch(error){try{db.exec('ROLLBACK TO rollback_probe; RELEASE rollback_probe');}catch{}timeline.push(['rollback lỗi',error.message]);}}
    const rows=db.prepare('SELECT * FROM orders ORDER BY id').all(),newRows=rows.filter((r)=>r.id>1200),bad=rows.filter((r)=>r.amount_minor!==r.id*13||r.currency!=='VND');
    const checks=[check('data','Đủ 1.225 đơn và đúng tiền/currency',rows.length===1225&&bad.length===0,`${rows.length} dòng; ${bad.length} dòng sai/chưa backfill`),check('writer','Writer cũ vẫn hoạt động',writerCompatible&&input.strategy==='expand'),check('new-rows','Đơn phát sinh khi backfill đều đã chuyển',newRows.length===25&&newRows.every((r)=>r.amount_minor===r.id*13&&r.currency==='VND')),check('rollback','Đã chạy thử rollback ứng dụng và đối chiếu',rollbackOk)];
    return result(checks,[table('timeline','Lịch thực thi migration',['Bước','Kết quả'],timeline),metric('counts','Đối chiếu dữ liệu',[{label:'Số lô backfill',value:batches},{label:'Tổng đơn',value:rows.length},{label:'Đơn phát sinh giữa backfill',value:newRows.length},{label:'Dòng chưa đúng',value:bad.length}]),table('new-orders','Mẫu đơn mới cuối watermark',Object.keys(rows[0]),rows.slice(-8).map(Object.values))]);
  }finally{db.close();}
}

function recovery(input,fixtureDirectory) {
  const directory=fixtureDirectory??fs.mkdtempSync(path.join(os.tmpdir(),'ct-workshop-restore-'));let source,restored;
  try{
    source=new DatabaseSync(path.join(directory,'source.db'));source.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY,balance INTEGER); INSERT INTO accounts VALUES('A',10000),('B',10000); CREATE TABLE ledger(event_id INTEGER,amount INTEGER)");
    function apply(db,id,dedupe){if(dedupe&&db.prepare('SELECT 1 FROM ledger WHERE event_id=?').get(id))return false;const amount=id===12?9000:id*10;db.exec('BEGIN');try{db.prepare("UPDATE accounts SET balance=balance-? WHERE id='A'").run(amount);if(id!==12)db.prepare("UPDATE accounts SET balance=balance+? WHERE id='B'").run(amount);db.prepare('INSERT INTO ledger VALUES(?,?)').run(id,amount);db.exec('COMMIT');return true;}catch(error){db.exec('ROLLBACK');throw error;}}
    for(let id=1;id<=12;id++){apply(source,id,false);if([5,10,12].includes(id))source.prepare('VACUUM INTO ?').run(path.join(directory,`snapshot-${id}.db`));}
    source.close();source=null;fs.copyFileSync(path.join(directory,`snapshot-${input.snapshot}.db`),path.join(directory,'restored.db'));restored=new DatabaseSync(path.join(directory,'restored.db'));
    let applied=0;for(let id=1;id<=input.replayTo;id++)if(apply(restored,id,input.dedupe))applied++;
    const balances=restored.prepare('SELECT * FROM accounts ORDER BY id').all(),events=restored.prepare('SELECT event_id,COUNT(*) AS copies FROM ledger GROUP BY event_id ORDER BY event_id').all(),integrity=input.verify?restored.prepare('PRAGMA integrity_check').get().integrity_check:'chưa chạy',expected=[9340,10660];
    const checks=[check('target','Đúng số dư sau sự kiện #11',balances.every((r,i)=>r.balance===expected[i]),balances.map((r)=>`${r.id}=${r.balance}`).join(', ')),check('once','Mỗi event chỉ có một bản ghi',events.every((e)=>e.copies===1),`${events.reduce((s,r)=>s+r.copies,0)} ledger / ${events.length} event_id`),check('cutoff','Không nhận sự kiện phá hỏng #12',!events.some((e)=>e.event_id===12)&&events.length===11),check('verify','Đã chạy kiểm tra file và đối soát nghiệp vụ',input.verify&&integrity==='ok'&&balances.reduce((s,r)=>s+r.balance,0)===20000,`integrity=${integrity}; tổng tiền=${balances.reduce((s,r)=>s+r.balance,0)}`)];
    return result(checks,[log('restore','Các bước đã thực thi',`VACUUM INTO tạo snapshot #${input.snapshot}\nCopy snapshot → restored.db trong thư mục tạm\nReplay journal #1..#${input.replayTo}: áp dụng ${applied} event; dedupe=${input.dedupe}\nPRAGMA integrity_check: ${integrity}\nĐã xóa fixture sau khi lấy bằng chứng.`),table('balances','Số dư từ DB khôi phục',['Tài khoản','Số dư'],balances.map(Object.values)),table('ledger','Journal đã hiện diện',['Event','Số bản sao'],events.map(Object.values))]);
  }finally{source?.close();restored?.close();fs.rmSync(directory,{recursive:true,force:true});}
}

function responseWorkload(plan,bounded){
  const concurrency=plan==='rollback'?6:plan==='pool'?24:12,retry=bounded?1:plan==='retry'?8:4,capacity=8;let success=0,attempts=0,errors=0;
  const t=performance.now();
  const requests=120;
  for(let offset=0;offset<requests;offset+=concurrency)for(let slot=0;slot<Math.min(concurrency,requests-offset);slot++){
    // Each batch is an explicit simultaneous fixture; rejected slots stay saturated on immediate retry.
    for(let attempt=0;attempt<=retry;attempt++){attempts++;if(slot<capacity){success++;break;}errors++;}
  }
  return {concurrency,retry,capacity,requests,success,errors,attempts,ms:round(performance.now()-t)};
}
function response(action,input,context){
  const baseline=responseWorkload('deploy',false),sources=context.sources??[];
  if(action==='collect'){
    const texts={metrics:`Sau deploy: concurrency=${baseline.concurrency}, database tối đa ${baseline.capacity} slot; ${baseline.success}/${baseline.requests} request thành công; ${baseline.attempts} lần thử.`,trace:'checkout → acquire connection → pool_capacity_exceeded; các request đã có slot hoàn tất. Không thấy upstream payment timeout.',deploy:'Diff cấu hình: max_inflight 6 → 12; immediate_retries 1 → 4. Database giữ 8 slot. Không đổi schema.',logs:'request_id=req-009 error=pool_capacity_exceeded attempts=5; request_id=req-003 status=201 attempts=1. Retry diễn ra ngay khi batch vẫn chiếm đủ slot.'};
    const next={...context,sources:[...new Set([...sources,input.source])]},enough=next.sources.length>=2;
    return result([check('evidence','Có ít nhất hai nguồn bằng chứng',enough,`${next.sources.length} nguồn đã thu`),check('budget','Giữ kết nối trong ngân sách',false),check('verify','Đã kiểm chứng request và retry hữu hạn',false),check('timeline','Timeline có bằng chứng + biện pháp + kết quả',false)],[log('source-'+input.source,`Bằng chứng: ${input.source}`,texts[input.source])],next,'Đã lưu bằng chứng. Đối chiếu ít nhất hai nguồn trước khi chọn biện pháp.');
  }
  const after=responseWorkload(input.plan,input.bounded),enough=sources.length>=2,within=after.concurrency<=after.capacity,verified=input.verify&&after.success===after.requests&&after.retry<=1;
  return result([check('evidence','Có ít nhất hai nguồn bằng chứng',enough,`${sources.length} nguồn`),check('budget','Giữ kết nối trong ngân sách',within,`${after.concurrency} inflight / ${after.capacity} slot database`),check('verify','Đã kiểm chứng request thành công và retry hữu hạn',verified,`${after.success}/${after.requests} thành công; tối đa ${after.retry} retry`),check('timeline','Timeline đủ bằng chứng, biện pháp và kết quả',enough&&input.verify)],[table('before-after','Kết quả bộ request fixture',['Cấu hình','Request','Thành công','Lỗi từng lần thử','Attempts','Inflight','DB slots','Retry tối đa','ms cục bộ'],[['Deploy',baseline.requests,baseline.success,baseline.errors,baseline.attempts,baseline.concurrency,baseline.capacity,baseline.retry,baseline.ms],['Phương án',after.requests,after.success,after.errors,after.attempts,after.concurrency,after.capacity,after.retry,after.ms]]),log('decision','Quyết định đã thực thi',`Nguồn đã xem: ${sources.join(', ')}\nBiện pháp: ${input.plan}\nRetry có giới hạn: ${input.bounded}\nChạy xác minh: ${input.verify}`)],{...context,mitigated:true});
}

async function security(input){
  const db=dbNew(),secret='fixture-auth-secret',revoked=new Set(['revoked-session']);
  db.exec("CREATE TABLE invoices(id INTEGER PRIMARY KEY,tenant TEXT,amount INTEGER); INSERT INTO invoices VALUES(1,'A',100),(2,'B',200)");
  const token=(claims)=>{const payload=Buffer.from(JSON.stringify(claims)).toString('base64url');return payload+'.'+crypto.createHmac('sha256',secret).update(payload).digest('base64url');};
  const alice={id:'alice',tenant:'A',role:'reader',sid:'s1'},adminA={id:'admin-a',tenant:'A',role:'admin',sid:'s2'},adminB={id:'admin-b',tenant:'B',role:'admin',sid:'s3'};
  async function handle(req){
    let user;
    if(input.identity==='header')user={id:req.headers.get('x-user'),tenant:req.headers.get('x-tenant'),role:req.headers.get('x-role')};
    else{
      const [payload,signature]=String(req.headers.get('authorization')??'').replace(/^Bearer /,'').split('.');
      if(!payload||!signature)return new Response('unauthenticated',{status:401});
      const expected=crypto.createHmac('sha256',secret).update(payload).digest('base64url');
      if(signature.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))return new Response('bad signature',{status:401});
      try{user=JSON.parse(Buffer.from(payload,'base64url').toString());}catch{return new Response('invalid token',{status:401});}
      if(revoked.has(user.sid))return new Response('revoked',{status:401});
    }
    if(!user?.id)return new Response('unauthenticated',{status:401});
    const id=Number(new URL(req.url).pathname.split('/').at(-1)),invoice=db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
    if(!invoice)return new Response('not found',{status:404});
    if(req.method==='GET'){
      if(input.readScope==='tenant'&&invoice.tenant!==user.tenant)return new Response('not found',{status:404});
      return Response.json(invoice);
    }
    if((input.writeScope==='role'||input.writeScope==='tenant-role')&&user.role!=='admin')return new Response('forbidden',{status:403});
    if(input.writeScope==='tenant-role'&&invoice.tenant!==user.tenant)return new Response('not found',{status:404});
    const body=await req.json();
    if(!Number.isInteger(body.amount)||body.amount<0)return new Response('invalid amount',{status:400});
    db.prepare('UPDATE invoices SET amount=? WHERE id=?').run(body.amount,id);return Response.json({updated:true});
  }
  const cases=[['Đọc cùng tenant',alice,'GET',1,200],['Đọc tenant khác',alice,'GET',2,404],['Reader sửa',alice,'PATCH',1,403],['Admin cùng tenant sửa',adminA,'PATCH',1,200],['Admin khác tenant sửa',adminB,'PATCH',1,404],['Phiên logout',{...alice,sid:'revoked-session'},'GET',1,401],['Token giả',alice,'GET',1,401],['Không đăng nhập',null,'GET',1,401]],rows=[],preserved=[];
  try{
    for(const [name,claims,method,id,expected]of cases){
      const headers=claims?{'authorization':'Bearer '+(name==='Token giả'?'eyJpZCI6ImF0dGFja2VyIn0.invalid':token(claims)),'x-user':claims.id,'x-tenant':claims.tenant,'x-role':claims.role}:{};
      const before=db.prepare('SELECT amount FROM invoices WHERE id=?').get(id).amount;
      const response=await handle(new Request('https://fixture.invalid/invoices/'+id,{method,headers,...(method==='PATCH'?{body:JSON.stringify({amount:900+rows.length})}:{})}));
      const after=db.prepare('SELECT amount FROM invoices WHERE id=?').get(id).amount,unchanged=expected===200||before===after;preserved.push(unchanged);
      rows.push([name,method,id,expected,response.status,response.status===expected&&unchanged?'đạt':'chưa đạt',before,after]);
    }
    const pass=(i)=>rows[i][3]===rows[i][4];
    return result([check('read','Đọc đúng tenant, từ chối đọc chéo',pass(0)&&pass(1)),check('identity','Từ chối token giả, logout và chưa login',pass(5)&&pass(6)&&pass(7)),check('role','Reader không sửa; admin đúng tenant được sửa',pass(2)&&pass(3)&&preserved[2]),check('isolation','Admin khác tenant bị chặn và dữ liệu đích được bảo vệ',pass(4)&&preserved[4]&&db.prepare('SELECT amount FROM invoices WHERE id=2').get().amount===200,`Trước/sau PATCH chéo tenant: ${rows[4][6]} → ${rows[4][7]}`)],[table('requests','Ma trận Request/Response và dữ liệu đích',['Ca','Method','Invoice','HTTP cần','HTTP thực','Kết quả','Amount trước','Amount sau'],rows),table('invoices','Dữ liệu cuối bộ kiểm thử',['Id','Tenant','Amount'],db.prepare('SELECT * FROM invoices ORDER BY id').all().map(Object.values))]);
  }finally{db.close();}
}

function design(input,context){
  const current=context.round??1,rounds=context.rounds??[],load=current===1?200:2000,capacity=input.instances*input.regions*500,surviving=input.instances*Math.max(0,input.regions-1)*500;
  const durable=input.ack!=='memory',enough=capacity>=load,idempotent=current<2||input.idempotency,loss=current<3||input.regions>=3&&input.ack==='quorum'&&input.traffic==='failover'&&surviving>=load;
  const passed=enough&&durable&&idempotent&&loss;
  const critique=[];
  if(!enough)critique.push(`Năng lực ${capacity}/s thấp hơn tải ${load}/s.`);
  if(!durable)critique.push('Trả 201 sau ghi bộ nhớ làm mất đơn đã xác nhận khi tiến trình chết.');
  if(!idempotent)critique.push('Đối tác gửi lặp có thể tạo hai đơn; cần khóa bền vững theo tenant + request.');
  if(current===3){if(input.regions<3)critique.push('Với quorum chịu mất một vùng, cần tối thiểu 3 vùng bỏ phiếu trong mô hình này.');if(input.ack!=='quorum')critique.push('Commit một vùng hoặc bộ nhớ không đáp ứng RPO=0 khi mất vùng đó.');if(input.traffic!=='failover')critique.push('Chuyển tay không đáp ứng phục vụ ngay khi vùng mất.');if(surviving<load)critique.push(`Sau mất một vùng còn ${surviving}/s, thiếu so với ${load}/s.`);}
  const retained=rounds.filter((r)=>r.round<current);
  const nextRounds=passed?[...retained,{round:current,configuration:input,capacity,surviving}]:retained;
  const checks=[1,2,3].map((n)=>check('round-'+n,`Vòng ${n}: ${n===1?'đủ tải và commit bền vững':n===2?'chịu tải tăng và gửi lặp':'mất một vùng vẫn phục vụ, RPO=0'}`,nextRounds.some((r)=>r.round===n)));
  const next={...context,round:passed?Math.min(3,current+1):current,rounds:nextRounds};
  return result(checks,[metric('capacity','Kiểm chứng ràng buộc vòng '+current,[{label:'Tải cần',value:load,unit:'request/s'},{label:'Năng lực bình thường',value:capacity,unit:'request/s'},{label:'Năng lực sau mất một vùng',value:surviving,unit:'request/s'},{label:'Chi phí instance',value:input.instances*input.regions}]),log('critique','Nhận xét thiết kế',critique.length?critique.join('\n'):`Vòng ${current} đạt ràng buộc của mô hình. ${current<3?`Yêu cầu tiếp theo: ${current===1?'2.000 request/s và đối tác gửi trùng.':'mất một vùng, vẫn 2.000 request/s, RPO=0 cho đơn trả 201.'}`:'Bạn đã qua đủ ba vòng. Quorum thêm độ trễ và chi phí liên vùng; cần benchmark thực trước khi triển khai.'}`),{id:'rationale',kind:'text',title:'Lập luận của bạn (không tự chấm)',text:input.rationale||'(Chưa ghi lập luận)'}],next,passed&&current<3?`Vòng ${current} đã đạt. Hãy sửa cấu hình và nộp vòng ${current+1}; yêu cầu mới nằm trong nhận xét.`:undefined);
}

export async function executeFixture({labId,action,input,context={},fixtureDirectory}){
  if(labId==='sql')return sql(input);
  if(labId==='partner')return partner(input);
  if(labId==='benchmark')return benchmark(input);
  if(labId==='observability')return observability(action,input,context);
  if(labId==='faults')return faults(input);
  if(labId==='migration')return migration(input);
  if(labId==='recovery')return recovery(input,fixtureDirectory);
  if(labId==='response')return response(action,input,context);
  if(labId==='security')return security(input);
  if(labId==='design')return design(input,context);
  throw new Error('Không tìm thấy fixture.');
}
