import type { PracticeItem, PracticeKind } from './types';

export interface QuizRun {
  version: 1;
  ids: string[];
  results: (0|1|2)[];
  startedAt: string;
  label: string;
}
export interface QuizHistory {
  runStartedAt?: string;
  finishedAt: string;
  label: string;
  total: number;
  correct: number;
  partial: number;
}
function shuffle<T>(input: T[], random:()=>number): T[] {
  const a=[...input];
  for(let i=a.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}
  return a;
}

/** Cân bằng dạng câu; tránh lặp cùng họ tình huống khi vẫn còn họ khác để chọn. */
export function selectQuestions(items: PracticeItem[], count: number, random:()=>number=Math.random): string[] {
  const groups=new Map<PracticeKind,PracticeItem[]>();
  for(const item of shuffle(items,random)) groups.set(item.kind,[...(groups.get(item.kind)??[]),item]);
  const kinds=shuffle([...groups.keys()],random), seen=new Set<string>(), ids:string[]=[];
  const limit=Math.min(Math.max(0,Math.floor(count)),items.length);
  while(ids.length<limit){
    let progress=false;
    for(const kind of kinds){
      if(ids.length>=limit)break;
      const bucket=groups.get(kind)!;
      let index=bucket.findIndex((it)=>!seen.has(it.family??it.id));
      if(index<0)continue;
      const [item]=bucket.splice(index,1);
      seen.add(item.family??item.id);ids.push(item.id);progress=true;
    }
    if(!progress){
      // Bộ lọc một họ có thể yêu cầu nhiều biến thể; chỉ lặp họ sau khi hết lựa chọn khác.
      if(![...groups.values()].some((b)=>b.length))break;
      seen.clear();
    }
  }
  return ids;
}

export function parseRun(raw: string|null, known: Set<string>): QuizRun|null {
  try {
    const run:unknown=JSON.parse(raw??'null');
    if(!run||typeof run!=='object')return null;
    const r=run as QuizRun;
    if(r.version!==1||!Array.isArray(r.ids)||r.ids.length<1||r.ids.length>40||new Set(r.ids).size!==r.ids.length||!r.ids.every((id)=>typeof id==='string'&&known.has(id))||!Array.isArray(r.results)||r.results.length>r.ids.length||!r.results.every((x)=>[0,1,2].includes(x))||typeof r.label!=='string'||r.label.length>200||typeof r.startedAt!=='string'||!Number.isFinite(Date.parse(r.startedAt)))return null;
    return r;
  } catch {return null;}
}

export const sessionSummary = (run:QuizRun) => ({
  correct:run.results.filter((r)=>r===2).length,
  partial:run.results.filter((r)=>r===1).length,
  revisit:run.ids.filter((_,i)=>run.results[i]!==undefined&&run.results[i]<2),
});
