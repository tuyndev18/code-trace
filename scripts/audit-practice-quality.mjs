import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createServer} from 'vite';
const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',logLevel:'error'});
try{
  const {ALL_ITEMS,ITEMS,FIELDWORK_ITEMS,SUPPLEMENT_ITEMS,itemById,lessonItems,PRACTICE_CURATION}=await vite.ssrLoadModule('/src/practice/index.ts');
  const {PHASES}=await vite.ssrLoadModule('/src/lessons/track.ts');
  const {practiceFocus,practiceFamily}=await vite.ssrLoadModule('/src/practice/curation.ts');
  const {selectQuestions,parseRun}=await vite.ssrLoadModule('/src/practice/session.ts');
  assert.equal(new Set(ALL_ITEMS.map((it)=>it.id)).size,ALL_ITEMS.length);
  assert.ok(PRACTICE_CURATION.calculation<=ITEMS.length*.1);
  assert.equal(ITEMS.length+SUPPLEMENT_ITEMS.length,ALL_ITEMS.length);
  for(const item of SUPPLEMENT_ITEMS)assert.equal(itemById(item.id)?.id,item.id,'Archived IDs must stay addressable');
  for(const item of ALL_ITEMS.filter((it)=>!it.moduleOnly))assert.ok(ITEMS.some((x)=>x.id===item.id),'Existing end-of-lesson items must remain active');
  for(const item of FIELDWORK_ITEMS)assert.ok(!lessonItems(item.lesson).some((x)=>x.id===item.id),'New labs must not inflate lesson completion');
  let quizChecks=0;
  for(const count of [3,10,20,40])for(let seed=1;seed<=30;seed++){
    let state=seed;const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/2**32;};
    const ids=selectQuestions(ITEMS,count,random),math=ids.filter((id)=>practiceFocus(itemById(id))==='calculation').length;
    assert.ok(math<=ids.length*.1,`${count}: ${math}/${ids.length}`);assert.equal(new Set(ids).size,ids.length);quizChecks++;
  }
  const known=new Set(ALL_ITEMS.map((it)=>it.id));
  if(SUPPLEMENT_ITEMS.length)assert.ok(parseRun(JSON.stringify({version:1,ids:[SUPPLEMENT_ITEMS[0].id],results:[],startedAt:'2026-12-01T00:00:00Z',label:'Phiên cũ'}),known));
  const report={reviewDate:'2026-12-01',baseline:{total:8598,parameterVariants:6915},current:{totalInventory:ALL_ITEMS.length,active:ITEMS.length,reasoning:PRACTICE_CURATION.reasoning,calculation:PRACTICE_CURATION.calculation,calculationPercent:Number((100*PRACTICE_CURATION.calculation/ITEMS.length).toFixed(2)),supplement:SUPPLEMENT_ITEMS.length,newAuthoredExercises:FIELDWORK_ITEMS.length,newIncidentFamilies:new Set(FIELDWORK_ITEMS.filter((x)=>x.kind==='investigation').map((x)=>x.family)).size},kinds:Object.fromEntries([...new Set(ITEMS.map((x)=>x.kind))].map((kind)=>[kind,ITEMS.filter((x)=>x.kind===kind).length])),phases:PHASES.map((p)=>{const items=ITEMS.filter((x)=>x.phase===p.key);return {key:p.key,title:p.title,level:p.level,active:items.length,reasoning:items.filter((x)=>practiceFocus(x)==='reasoning').length,families:new Set(items.map(practiceFamily)).size};}),reviewedExistingIds:['foundation.process-vs-thread','foundation.lost-update-counter','foundation.write-vs-fsync','foundation.minus-one-and-float'],fixes:['Clarified language/runtime and storage assumptions without changing published IDs','Empty order/set answers are not full credit','Discrete count fields require exact answers','Family grouping uses lesson identity when old content has no family','Active bank and aggregate quizzes enforce calculation share <=10%','Supplement IDs remain resolvable and old snapshots remain valid'],validation:{quizQuotaChecks:quizChecks,existingLessonItemsPreserved:true,newLabsExcludedFromLessonMastery:true,archivedIdsResolvable:true}};
  fs.writeFileSync('docs/practice-quality.json',JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report.current));console.log(`✓ ${quizChecks} quiz quota checks; IDs, old snapshots and lesson completion preserved. Report: docs/practice-quality.json`);
}finally{await vite.close();}
