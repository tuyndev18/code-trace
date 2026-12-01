import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'vite';
const v=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'error'});
try{
  const {FIELD_CASES,fieldItems}=await v.ssrLoadModule('/src/practice/fieldwork.ts');
  const {QUERY_LABS}=await v.ssrLoadModule('/src/practice/query-labs.ts');
  const {TEST_LABS}=await v.ssrLoadModule('/src/practice/test-labs.ts');
  const {gradeQuery,gradeTestLab,gradeInvestigation,gradeOrder,gradeSet}=await v.ssrLoadModule('/src/practice/grade.ts');
  const {practiceFocus,curatePractice}=await v.ssrLoadModule('/src/practice/curation.ts');
  const {selectQuestions}=await v.ssrLoadModule('/src/practice/session.ts');
  assert.equal(FIELD_CASES.length,32);assert.equal(QUERY_LABS.length,24);assert.equal(TEST_LABS.length,24);
  const all=[...fieldItems(),...QUERY_LABS,...TEST_LABS];
  assert.equal(all.length,208);assert.equal(new Set(all.map((x)=>x.id)).size,all.length);
  assert.ok(all.every((x)=>x.focus==='reasoning'&&x.collection==='fieldwork'));
  for(const q of QUERY_LABS){
    const db=new DatabaseSync(':memory:');
    try{db.exec(q.setup);const statement=db.prepare(q.sql);statement.setReturnArrays(true);const actual=statement.all();
      assert.deepEqual(actual,q.expected,`${q.id}: handwritten result must match actual SQLite`);
      assert.deepEqual(statement.columns().map((x)=>x.name),q.columns,q.id);
      const rows=q.expected.map((r)=>r.map((c)=>c===null?'NULL':c===''?"''":String(c)));
      assert.equal(gradeQuery(q,rows).result,2,q.id);
      assert.notEqual(gradeQuery(q,[...rows,Array(q.columns.length).fill('WRONG')]).result,2,q.id);
      if(q.expected.length)assert.notEqual(gradeQuery(q,[]).result,2,q.id);
    }finally{db.close();}
  }
  assert.equal(gradeOrder([]).result,0);assert.equal(gradeSet([],[]).result,0);
  for(const q of TEST_LABS){
    let solutions=0;
    for(let mask=0;mask<2**q.tests.length;mask++){
      const picks=q.tests.flatMap((_,i)=>mask&(1<<i)?[i]:[]),g=gradeTestLab(q,picks);
      if(g.result===2){solutions++;assert.ok(g.cost<=q.budget);assert.equal(g.covered.length,q.faults.length);}
    }
    assert.ok(solutions>0,`${q.id}: no feasible suite`);
    assert.equal(gradeTestLab(q,[]).result,0,q.id);
    assert.equal(gradeTestLab(q,q.tests.map((_,i)=>i)).result,0,`${q.id}: select-all must exceed budget`);
    assert.equal(gradeTestLab(q,[999]).result,0,q.id);
  }
  for(const q of all.filter((x)=>x.kind==='investigation')){
    const correct=q.hypotheses.findIndex((h)=>h.correct);
    assert.equal(gradeInvestigation(q,q.evidenceSets[0],correct).result,2,q.id);
    assert.equal(gradeInvestigation(q,[],correct).result,1,q.id);
    assert.equal(gradeInvestigation(q,q.evidenceSets[0],(correct+1)%q.hypotheses.length).result,0,q.id);
    assert.equal(gradeInvestigation(q,q.tools.map((t)=>t.id),correct).result,0,q.id);
    assert.equal(gradeInvestigation(q,['unknown'],correct).result,0,q.id);
  }
  const template=all[0],logic=Array.from({length:37},(_,i)=>({...template,id:`logic.${i}`,family:`logic-${i}`}));
  const math=Array.from({length:1000},(_,i)=>({...template,id:`math.${i}`,family:`math-${i}`,focus:'calculation'}));
  const curated=curatePractice([...logic,...math]);
  assert.ok(curated.calculation/curated.items.length<=.1);assert.equal(curated.reasoning,37);
  assert.equal(curated.archived.length+curated.items.length,1037);
  for(const n of [1,3,9,10,20,40]){
    const ids=selectQuestions([...logic,...math],n,()=>.34),byId=new Map([...logic,...math].map((x)=>[x.id,x]));
    const count=ids.filter((id)=>practiceFocus(byId.get(id))==='calculation').length;
    assert.ok(count<=ids.length*.1,`quota for ${n}: ${count}/${ids.length}`);
    assert.equal(new Set(ids).size,ids.length);
  }
  assert.deepEqual(selectQuestions(math,40),[],'A math-only filter cannot silently bypass aggregate quota');
  assert.equal(selectQuestions(logic,20).length,20);
  console.log(`✓ ${FIELD_CASES.length} incident families + ${QUERY_LABS.length} executable SQL fixtures + ${TEST_LABS.length} test design labs = ${all.length} authored exercises`);
  console.log('✓ SQL answers, feasible test budgets, evidence sufficiency, invalid/empty answers and strict 10% curation/session quotas');
}finally{await v.close();}
