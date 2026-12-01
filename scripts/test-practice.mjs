import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'vite';

const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'error'});
try {
  const {MODELS,modelItems}=await vite.ssrLoadModule('/src/practice/models.ts');
  const {PRODUCTION_CASES,caseItems}=await vite.ssrLoadModule('/src/practice/cases.ts');
  const {gradeAnswers,numericCorrect,parseDecimal,gradeEstimate,gradeSet,gradeOrder}=await vite.ssrLoadModule('/src/practice/grade.ts');
  const {selectQuestions,parseRun,sessionSummary}=await vite.ssrLoadModule('/src/practice/session.ts');
  const items=[...modelItems(),...caseItems()];
  assert.equal(MODELS.length,36);
  assert.equal(PRODUCTION_CASES.length,40);
  assert.equal(items.length,7192);
  assert.equal(new Set(items.map((x)=>x.id)).size,items.length);
  assert.equal(new Set(items.map((x)=>`${x.kind}\n${x.prompt}\n${x.context}`)).size,items.length,'No identical question/context pairs');
  for(const model of MODELS){
    const outcomes=new Set();
    assert.ok(fs.existsSync(`src/lessons/${model.lesson}.tsx`),model.lesson);
    for(const a of model.axes[0])for(const b of model.axes[1])for(const c of model.axes[2]){
      const solved=model.solve(a,b,c);outcomes.add(solved.pass);
      assert.deepEqual(solved,model.solve(a,b,c),'Deterministic answer');
      for(const field of solved.fields)assert.ok(Number.isFinite(field.answer),`${model.id}: finite answer`);
    }
    assert.equal(outcomes.size,2,`${model.id}: parameters must change the decision`);
  }
  const solve=(id,...args)=>MODELS.find((m)=>m.id===id).solve(...args);
  // Independent, concrete regression examples at business boundaries.
  assert.equal(solve('worker-pool',100,100,10).fields[0].answer,10);
  assert.equal(solve('db-pool',8,32,250).pass,false); // 256 > 230 usable.
  assert.equal(solve('queue-growth',1000,600,300).fields[0].answer,120000);
  assert.equal(solve('queue-growth',500,600,300).fields[0].answer,0);
  assert.equal(solve('retry-tree',100,3,4).fields[1].answer,8100);
  assert.equal(solve('deadline',500,5,200).fields[1].answer,-60);
  assert.equal(solve('replica-catchup',1000,1000,10000).pass,false);
  assert.equal(solve('migration-catchup',100000,500,800).fields[1].answer,118000);
  assert.equal(solve('quorum-overlap',5,2,3).pass,false);
  assert.equal(solve('quorum-overlap',5,3,3).pass,true);
  assert.equal(solve('join-fanout',100,2,3).fields[0].answer,600);
  assert.equal(solve('signed-wrap',8,10,100).fields[1].answer,-39);
  assert.equal(solve('subnet-capacity',27,30,2).fields[1].answer,-2);
  assert.equal(solve('utf8-payload',100,50,10).fields[1].answer,240);
  assert.ok(Math.abs(solve('slo-burn',99.9,.01,720).fields[1].answer-72)<1e-6);
  for(const c of PRODUCTION_CASES){
    assert.ok(fs.existsSync(`src/lessons/${c.lesson}.tsx`),c.lesson);
    assert.ok(c.evidence.split('\n').length>=2);
    assert.equal(c.actions.length,3);
    assert.equal(new Set(c.pairs.map((p)=>p[1])).size,c.pairs.length);
  }
  assert.equal(gradeAnswers([]).result,0);
  assert.deepEqual(gradeAnswers([true,false]),{result:1,score:.5});
  assert.equal(gradeAnswers([true,true]).result,2);
  assert.equal(numericCorrect(0,0),true);
  assert.equal(numericCorrect(-39,-39),true);
  assert.equal(numericCorrect(NaN,0),false);
  assert.equal(numericCorrect(101,100,.01,0),true);
  assert.equal(numericCorrect(101.1,100,.01,0),false);
  assert.equal(parseDecimal('1.024'),1.024);
  assert.equal(parseDecimal('1,024'),1.024);
  assert.equal(parseDecimal('-1e3'),-1000);
  for(const bad of ['', '   ', 'Infinity', '0x20', '1.2.3', '1,000,000']) assert.ok(Number.isNaN(parseDecimal(bad)),bad);
  assert.equal(gradeEstimate(100,100).result,2);
  assert.equal(gradeSet([0,2],[0,1]).result,0);
  assert.equal(gradeOrder([0,1,2]).result,2);
  const ids=selectQuestions(items,40,()=>.37);
  assert.equal(ids.length,40);
  assert.equal(new Set(ids).size,40);
  const byId=new Map(items.map((x)=>[x.id,x]));
  assert.equal(new Set(ids.map((id)=>byId.get(id).family)).size,40,'Avoid repeated parameter family while other families remain');
  const oneFamily=items.filter((it)=>it.family==='model-worker-pool');
  assert.equal(selectQuestions(oneFamily,40).length,0,'A calculation-only filter must not bypass the 10% reasoning-first quiz policy');
  assert.equal(selectQuestions([],10).length,0);
  const known=new Set(items.map((it)=>it.id)),run={version:1,ids:ids.slice(0,3),results:[2,1],startedAt:'2026-11-30T00:00:00Z',label:'Quiz'};
  assert.deepEqual(parseRun(JSON.stringify(run),known),run);
  assert.deepEqual(sessionSummary(run),{correct:1,partial:1,revisit:[run.ids[1]]});
  for(const bad of [null,'broken',JSON.stringify({...run,ids:['removed.question']}),JSON.stringify({...run,results:[4]}),JSON.stringify({...run,ids:[ids[0],ids[0]]})])assert.equal(parseRun(bad,known),null);
  console.log(`✓ ${MODELS.length} models ×64 datasets ×3 objectives + ${PRODUCTION_CASES.length} cases ×7 objectives = ${items.length} new exercises`);
  console.log('✓ Formula boundaries, changing decisions, grading, decimal parsing, balanced sampling and session recovery');
  const storage=new Map();
  globalThis.localStorage={getItem:(key)=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:(key)=>storage.delete(key)};
  try {
    const {recordPractice,clearMe}=await vite.ssrLoadModule('/src/engine/me.ts');
    await recordPractice('foundation.storage-regression',{result:2});
    await recordPractice('foundation.storage-regression',{result:2});
    let saved=JSON.parse(storage.get('codetrace.practice.guest.v1'))[0];
    assert.equal(saved.attempts,2);assert.equal(saved.correct,2);assert.equal(saved.interval,4,'Same-day repetitions do not compound the review interval');
    clearMe();
    await recordPractice('foundation.storage-regression',{result:0});
    saved=JSON.parse(storage.get('codetrace.practice.guest.v1'))[0];
    assert.equal(saved.attempts,3);assert.equal(saved.result,0);assert.equal(saved.interval,1);
    storage.set('codetrace.practice.guest.v1','invalid');clearMe();
    await recordPractice('foundation.storage-regression',{result:2});
    assert.equal(JSON.parse(storage.get('codetrace.practice.guest.v1'))[0].attempts,1);
    console.log('✓ Guest persistence, logout restoration, corrupted storage recovery and same-day scheduling');
  } finally {delete globalThis.localStorage;}
} finally {await vite.close();}
