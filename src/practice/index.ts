import { MISSION_ITEMS } from './missions';
import { PHASES } from '../lessons/track';
import { ITEMS_A } from './items-a';
import { ITEMS_B } from './items-b';
import { ITEMS_C } from './items-c';
import { ITEMS_D } from './items-d';
import { ITEMS_E } from './items-e';
import { ITEMS_F } from './items-f';
import { ITEMS_G } from './items-g';
import { ITEMS_H } from './items-h';
import { ITEMS_X01 } from './items-x01';
import { ITEMS_X02 } from './items-x02';
import { ITEMS_X03 } from './items-x03';
import { ITEMS_X04 } from './items-x04';
import { ITEMS_X05 } from './items-x05';
import { ITEMS_X06 } from './items-x06';
import { ITEMS_X07 } from './items-x07';
import { ITEMS_X08 } from './items-x08';
import { ITEMS_X09 } from './items-x09';
import { ITEMS_X10 } from './items-x10';
import { ITEMS_X11 } from './items-x11';
import { ITEMS_X12 } from './items-x12';
import { ITEMS_X13 } from './items-x13';
import { ITEMS_X14 } from './items-x14';
import { ITEMS_X15 } from './items-x15';
import { ITEMS_X16 } from './items-x16';
import { ITEMS_X17 } from './items-x17';
import { ITEMS_X18 } from './items-x18';
import { ITEMS_X19 } from './items-x19';
import { ITEMS_X20 } from './items-x20';
import { ITEMS_X21 } from './items-x21';
import { ITEMS_X22 } from './items-x22';
import { ITEMS_X23 } from './items-x23';
import { ITEMS_X24 } from './items-x24';
import { ITEMS_X25 } from './items-x25';
import { ITEMS_X26 } from './items-x26';
import { ITEMS_X27 } from './items-x27';
import { ITEMS_X28 } from './items-x28';
import { ITEMS_X29 } from './items-x29';
import { ITEMS_X30 } from './items-x30';
import { ITEMS_X31 } from './items-x31';
import { ITEMS_X32 } from './items-x32';
import { ITEMS_X33 } from './items-x33';
import { ITEMS_X34 } from './items-x34';
import { ITEMS_X35 } from './items-x35';
import { ITEMS_X36 } from './items-x36';
import { ITEMS_X37 } from './items-x37';
import { ITEMS_X38 } from './items-x38';
import { ITEMS_X39 } from './items-x39';
import { ITEMS_X40 } from './items-x40';
import type { PracticeItem } from './types';
import { ITEMS_CHALLENGES } from './items-challenges';
import { ITEMS_PRACTICAL_BASICS } from './items-practical-basics';
import { ITEMS_APPLIED } from './items-applied';
import { modelItems } from './models';
import { caseItems } from './cases';
import { fieldItems } from './fieldwork';
import { QUERY_LABS } from './query-labs';
import { TEST_LABS } from './test-labs';
import { curatePractice } from './curation';

export type { PracticeItem, PracticeKind, ChoiceItem, MultiItem, OrderItem, EstimateItem, ReviewItem, OpenItem } from './types';
export type { BooleanItem, MatchItem, ClozeItem, NumericItem, IncidentItem } from './types';
export type { QueryItem, TestLabItem, InvestigationItem } from './types';

/** Ngân hàng riêng của phòng luyện; vẫn trỏ về bài tham khảo nhưng không kéo dài quiz cuối bài. */
export const FIELDWORK_ITEMS = [...fieldItems(), ...QUERY_LABS, ...TEST_LABS];
export const MODULE_ITEMS = [...modelItems(), ...caseItems(), ...MISSION_ITEMS, ...FIELDWORK_ITEMS];

/** Toàn bộ mục luyện tập, theo thứ tự chặng của lộ trình. */
export const ALL_ITEMS: PracticeItem[] = (() => {
  const all = [...ITEMS_A, ...ITEMS_B, ...ITEMS_C, ...ITEMS_D, ...ITEMS_E, ...ITEMS_F, ...ITEMS_G, ...ITEMS_H, ...ITEMS_X01, ...ITEMS_X02, ...ITEMS_X03, ...ITEMS_X04, ...ITEMS_X05, ...ITEMS_X06, ...ITEMS_X07, ...ITEMS_X08, ...ITEMS_X09, ...ITEMS_X10, ...ITEMS_X11, ...ITEMS_X12, ...ITEMS_X13, ...ITEMS_X14, ...ITEMS_X15, ...ITEMS_X16, ...ITEMS_X17, ...ITEMS_X18, ...ITEMS_X19, ...ITEMS_X20, ...ITEMS_X21, ...ITEMS_X22, ...ITEMS_X23, ...ITEMS_X24, ...ITEMS_X25, ...ITEMS_X26, ...ITEMS_X27, ...ITEMS_X28, ...ITEMS_X29, ...ITEMS_X30, ...ITEMS_X31, ...ITEMS_X32, ...ITEMS_X33, ...ITEMS_X34, ...ITEMS_X35, ...ITEMS_X36, ...ITEMS_X37, ...ITEMS_X38, ...ITEMS_X39, ...ITEMS_X40];
  const order = new Map(PHASES.map((p, i) => [p.key, i]));
  all.push(...ITEMS_CHALLENGES);
  all.push(...ITEMS_PRACTICAL_BASICS);
  all.push(...ITEMS_APPLIED);
  all.push(...MODULE_ITEMS);
  return all
    .map((it, i) => ({ it, i }))
    .sort((a, b) => (order.get(a.it.phase) ?? 999) - (order.get(b.it.phase) ?? 999) || a.i - b.i)
    .map((x) => x.it);
})();

export const PRACTICE_CURATION=curatePractice(ALL_ITEMS);
export const ITEMS=PRACTICE_CURATION.items;
export const SUPPLEMENT_ITEMS=PRACTICE_CURATION.archived;
const BY_ID = new Map(ALL_ITEMS.map((it) => [it.id, it]));
export const itemById = (id: string) => BY_ID.get(id);
/** Câu theo chương dùng trong lộ trình cũ; phòng luyện lọc toàn bộ ITEMS trực tiếp. */
export const phaseItems = (phaseKey: string) => ALL_ITEMS.filter((it) => !it.moduleOnly && it.phase === phaseKey);
export const lessonItems = (lessonId: string) => ALL_ITEMS.filter((it) => !it.moduleOnly && it.lesson === lessonId);
