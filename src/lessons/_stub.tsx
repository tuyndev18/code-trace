import type { Lesson, Section } from '../engine/types';
import { Label, Stage } from '../viz/primitives';

/** Bài học giữ chỗ — sẽ được thay bằng bài thật. */
export function stub(
  id: string,
  section: Section,
  order: number,
  title: string,
  short: string,
  summary: string,
  stage?: number,
): Lesson {
  return {
    id,
    section,
    order,
    stage,
    draft: true,
    title,
    short,
    summary,
    code: [{ name: 'todo.txt', lang: 'text', source: '// Bài học đang được xây dựng' }],
    build: () => [{ state: {}, title: 'Bài học sắp có', note: summary }],
    View: () => (
      <Stage>
        <Label x={480} y={250} anchor="middle" size={30}>
          ✎ Bài này đang được vẽ…
        </Label>
        <Label x={480} y={290} anchor="middle" size={17} tone="muted">
          Trong lúc chờ, thử bài “Hành trình của một request” nhé.
        </Label>
      </Stage>
    ),
    Explain: () => (
      <>
        <h2>Sắp có</h2>
        <p>{summary}</p>
      </>
    ),
  };
}
