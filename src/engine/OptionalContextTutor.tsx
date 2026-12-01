import { lazy, Suspense } from 'react';
import type { ComponentType } from 'react';
import type { InputValues, Lesson } from './types';

type TutorProps = { lesson: Lesson; frameIndex: number; inputs: InputValues };

// An unfinished tutor must not prevent every lesson from loading. Vite includes
// the real component when its source exists; errors in that source still surface.
const modules = import.meta.glob<{ ContextTutor: ComponentType<TutorProps> }>('./ContextTutor.tsx');
const load = modules['./ContextTutor.tsx'];
const Tutor = load ? lazy(async () => ({ default: (await load()).ContextTutor })) : null;

export function OptionalContextTutor(props: TutorProps) {
  return Tutor ? <Suspense fallback={null}><Tutor {...props} /></Suspense> : null;
}
