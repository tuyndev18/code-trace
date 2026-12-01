import { useEffect, useState } from 'react';
const KEY = 'codetrace:curriculum:v1';
const EVENT = 'codetrace:curriculum';
export interface LabRecord { bookmark?: boolean; done?: boolean; note?: string; inputs?: Record<string, string>; step?: number; visited?: number; }
export type LabRecords = Record<string, LabRecord>;
export function readLabRecords(): LabRecords {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value)));
  } catch { return {}; }
}
export const labKey = (track: string, id: string) => `${track}/${id}`;
export function saveLabRecord(key: string, patch: Partial<LabRecord>): void {
  try { const records = readLabRecords(); localStorage.setItem(KEY, JSON.stringify({ ...records, [key]: { ...records[key], ...patch } })); }
  catch { /* Study remains usable if browser storage is unavailable. */ }
  window.dispatchEvent(new Event(EVENT));
}
export function useLabRecords(): LabRecords {
  const [records, setRecords] = useState(readLabRecords);
  useEffect(() => {
    const update = () => setRecords(readLabRecords());
    window.addEventListener(EVENT, update);
    window.addEventListener('storage', update);
    return () => { window.removeEventListener(EVENT, update); window.removeEventListener('storage', update); };
  }, []);
  return records;
}
