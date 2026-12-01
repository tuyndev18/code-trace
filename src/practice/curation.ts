import type { PracticeItem } from './types';

export const MAX_CALCULATION_SHARE = 0.1;
export function practiceFocus(item: PracticeItem): 'reasoning' | 'calculation' {
  return item.focus ?? (item.origin==='model'||item.kind==='numeric'||item.kind==='estimate'?'calculation':'reasoning');
}
export const practiceFamily=(item:PracticeItem)=>item.family??(item.lesson?`lesson-${item.lesson}`:item.id);

/** Kho chính giữ ≤10% bài tính. Mọi ID còn lại vẫn tra cứu được trong ALL_ITEMS. */
export function curatePractice(all: PracticeItem[]) {
  const reasoning=all.filter((it)=>practiceFocus(it)==='reasoning');
  const quota=Math.floor(reasoning.length/9);
  const calculations=all.filter((it)=>practiceFocus(it)==='calculation');
  const selected:PracticeItem[]=[],seen=new Set<string>();
  // Ưu tiên các câu đã nằm trong bài học và nhiệm vụ đã phát hành.
  for(const item of calculations.filter((it)=>!it.moduleOnly||it.id.includes('.arcade-'))){
    if(selected.length>=quota)break;
    selected.push(item);seen.add(item.id);
  }
  // Một đại diện mỗi họ trước khi thêm biến thể thứ hai. Không ưu tiên số lượng của một họ.
  const families=new Map<string,PracticeItem[]>();
  for(const item of calculations.filter((it)=>!seen.has(it.id))){
    const key=practiceFamily(item),bucket=families.get(key)??[];bucket.push(item);families.set(key,bucket);
  }
  while(selected.length<quota){
    let added=false;
    for(const bucket of families.values()){
      if(selected.length>=quota)break;
      const item=bucket.shift();if(item){selected.push(item);seen.add(item.id);added=true;}
    }
    if(!added)break;
  }
  const ids=new Set([...reasoning,...selected].map((it)=>it.id));
  return {items:all.filter((it)=>ids.has(it.id)),archived:all.filter((it)=>!ids.has(it.id)),reasoning:reasoning.length,calculation:selected.length};
}
