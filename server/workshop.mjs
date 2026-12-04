import { Router } from 'express';
import crypto from 'node:crypto';
import { db, tx } from './db.mjs';
import { requireUser } from './auth.mjs';
import { WORKSHOP_LABS, workshopLab } from './workshop-catalog.mjs';
import { initialWorkshopState, applyWorkshopAction } from './workshop-engine.mjs';

// Also safe when a deployment imports the router before the consolidated migration exists.
db.exec(`CREATE TABLE IF NOT EXISTS workshop_runs(
  id TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lab_id TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT(datetime('now')),updated_at TEXT NOT NULL DEFAULT(datetime('now')),completed_at TEXT
);CREATE INDEX IF NOT EXISTS workshop_runs_user ON workshop_runs(user_id,updated_at);`);

export const workshopRouter=Router();
workshopRouter.use(requireUser);
const validId=/^[a-zA-Z0-9_-]{8,80}$/;
const RUN_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObject=(v)=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const rowFor=(uid,id)=>db.prepare('SELECT * FROM workshop_runs WHERE user_id=? AND id=?').get(uid,id);
const summary=(row)=>({id:row.id,labId:row.lab_id,revision:row.revision,createdAt:row.created_at,updatedAt:row.updated_at,completedAt:row.completed_at});
function publicRun(row){
  const state=JSON.parse(row.state);
  return {...summary(row),lab:workshopLab(row.lab_id),evidence:state.evidence,checks:state.checks,feedback:state.feedback,history:state.history,inputsByAction:state.inputsByAction??{},...(state.artifact?{artifact:state.artifact}:{})};
}
function stable(value){if(Array.isArray(value))return value.map(stable);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map((key)=>[key,stable(value[key])]));return value;}
const digest=(value)=>crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
export const exportWorkshopRuns=(uid)=>db.prepare('SELECT * FROM workshop_runs WHERE user_id=? ORDER BY created_at,id').all(uid).map(publicRun);

workshopRouter.param('id',(req,res,next,id)=>RUN_ID.test(id)?next():res.status(404).json({error:'Không tìm thấy phiên thực hành.'}));
workshopRouter.get('/',(req,res)=>{
  const runs=db.prepare('SELECT id,lab_id,revision,created_at,updated_at,completed_at FROM workshop_runs WHERE user_id=? ORDER BY updated_at DESC,rowid DESC LIMIT 200').all(req.user.id);
  res.json({labs:WORKSHOP_LABS,runs:runs.map(summary)});
});
workshopRouter.post('/runs',(req,res)=>{
  const lab=typeof req.body?.labId==='string'?workshopLab(req.body.labId):null;if(!lab)return res.status(400).json({error:'Chọn một lab hợp lệ.'});
  const count=db.prepare('SELECT COUNT(*) AS n FROM workshop_runs WHERE user_id=?').get(req.user.id).n;
  if(count>=500)return res.status(429).json({error:'Tài khoản đã có 500 phiên thực hành. Tiếp tục phiên đã có để giữ lịch sử gọn.'});
  const id=crypto.randomUUID(),state=initialWorkshopState(lab.id);
  db.prepare('INSERT INTO workshop_runs(id,user_id,lab_id,state) VALUES(?,?,?,?)').run(id,req.user.id,lab.id,JSON.stringify(state));
  res.status(201).json(publicRun(rowFor(req.user.id,id)));
});
workshopRouter.get('/runs/:id',(req,res)=>{
  const row=rowFor(req.user.id,req.params.id);if(!row)return res.status(404).json({error:'Không tìm thấy phiên thực hành.'});res.json(publicRun(row));
});
workshopRouter.post('/runs/:id/actions',async(req,res)=>{
  const uid=req.user.id,id=req.params.id,body=req.body;
  if(!body||!Number.isInteger(body.revision)||body.revision<0||!validId.test(body.actionId??'')||typeof body.action!=='string'||body.action.length>64||(body.input!==undefined&&!isObject(body.input))||Object.keys(body).some((k)=>!['revision','actionId','action','input'].includes(k)))fail('Cần revision, actionId hợp lệ và action.');
  let row=rowFor(uid,id);if(!row)fail('Không tìm thấy phiên thực hành.',404);
  const before=JSON.parse(row.state),hash=digest({action:body.action,input:body.input??{}}),receipt=before.receipts.find((r)=>r.id===body.actionId);
  if(receipt){if(receipt.hash!==hash)fail('actionId đã dùng cho nội dung khác.',409);return res.json(publicRun(row));}
  if(row.completed_at)fail('Hồ sơ đã hoàn tất. Tạo phiên mới để thử phương án khác.',409);
  if(row.revision!==body.revision)fail('Phiên đã thay đổi ở tab khác. Tải lại trước khi gửi tiếp.',409);
  const changed=await applyWorkshopAction(row.lab_id,before,body.action,body.input??{},uid);
  changed.state.receipts.push({id:body.actionId,hash});
  const completedAt=changed.completed?new Date().toISOString():null,updatedAt=new Date().toISOString();
  const saved=tx(()=>{
    const update=db.prepare('UPDATE workshop_runs SET state=?,revision=revision+1,updated_at=?,completed_at=? WHERE user_id=? AND id=? AND revision=? AND completed_at IS NULL').run(JSON.stringify(changed.state),updatedAt,completedAt,uid,id,body.revision);
    if(update.changes&&changed.completed)db.prepare("INSERT INTO activity(user_id,kind,lesson_id) VALUES(?,'review',?) ON CONFLICT DO NOTHING").run(uid,'workshop-'+row.lab_id);
    return Boolean(update.changes);
  });
  row=rowFor(uid,id);
  if(!saved){const existing=JSON.parse(row.state).receipts.find((r)=>r.id===body.actionId);if(!existing||existing.hash!==hash)fail('Một thao tác khác đã cập nhật phiên. Tải lại trước khi thử tiếp.',409);}
  res.json(publicRun(row));
});
workshopRouter.use((error,_req,res,_next)=>{
  const status=[400,404,409,429].includes(error.status)?error.status:500;
  if(status===500)console.error('[workshop]',error);
  res.status(status).json({error:status===500?'Chưa thực thi được lab. Thử lại sau.':error.message});
});
