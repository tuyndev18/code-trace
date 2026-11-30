import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BACKEND_LANGS, type BackendLang, type CodeFile, type CodeLang } from './types';
import './code.css';

/* ---------------- Ngôn ngữ backend đang chọn (nhớ cho mọi bài) ---------------- */

const LANG_KEY = 'codetrace:lang';
const LANG_EVT = 'codetrace:lang';

function readLang(): BackendLang {
  try {
    const v = localStorage.getItem(LANG_KEY);
    if (v && BACKEND_LANGS.some((l) => l.id === v)) return v as BackendLang;
  } catch {
    /* bỏ qua */
  }
  return 'go';
}

export function useBackendLang(): [BackendLang, (l: BackendLang) => void] {
  const [lang, setLang] = useState(readLang);
  useEffect(() => {
    const on = () => setLang(readLang());
    window.addEventListener(LANG_EVT, on);
    return () => window.removeEventListener(LANG_EVT, on);
  }, []);
  const set = (l: BackendLang) => {
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      /* bỏ qua */
    }
    window.dispatchEvent(new Event(LANG_EVT));
  };
  return [lang, set];
}

const VARIANT_LANG: Record<BackendLang, CodeLang> = { go: 'go', node: 'ts', java: 'java', csharp: 'csharp', rust: 'rust' };

/* ---------------- Tô màu cú pháp (gọn, đủ dùng để đọc) ---------------- */

const KEYWORDS: Record<CodeLang, string[]> = {
  go: ['package', 'import', 'func', 'return', 'if', 'else', 'for', 'range', 'go', 'defer', 'select', 'case', 'switch', 'default', 'var', 'const', 'type', 'struct', 'interface', 'map', 'chan', 'nil', 'true', 'false', 'break', 'continue', 'error', 'string', 'int', 'int64', 'byte', 'bool', 'any', 'make', 'new', 'len', 'append', 'panic'],
  js: ['const', 'let', 'var', 'await', 'async', 'function', 'return', 'if', 'else', 'while', 'for', 'of', 'new', 'import', 'from', 'export', 'try', 'catch', 'throw', 'true', 'false', 'null'],
  ts: ['const', 'let', 'await', 'async', 'function', 'return', 'if', 'else', 'while', 'for', 'of', 'new', 'import', 'from', 'export', 'try', 'catch', 'finally', 'throw', 'true', 'false', 'null', 'undefined', 'type', 'interface', 'string', 'number', 'boolean', 'class', 'extends'],
  java: ['package', 'import', 'public', 'private', 'protected', 'class', 'interface', 'record', 'static', 'final', 'void', 'return', 'if', 'else', 'for', 'while', 'new', 'try', 'catch', 'finally', 'throw', 'throws', 'true', 'false', 'null', 'var', 'int', 'long', 'boolean', 'String', 'extends', 'implements'],
  csharp: ['using', 'namespace', 'public', 'private', 'protected', 'internal', 'class', 'record', 'interface', 'static', 'readonly', 'async', 'await', 'void', 'return', 'if', 'else', 'for', 'foreach', 'while', 'new', 'try', 'catch', 'finally', 'throw', 'true', 'false', 'null', 'var', 'int', 'long', 'bool', 'string', 'Task'],
  rust: ['use', 'mod', 'pub', 'fn', 'let', 'mut', 'const', 'struct', 'enum', 'impl', 'trait', 'match', 'if', 'else', 'for', 'loop', 'while', 'in', 'return', 'async', 'await', 'move', 'Some', 'None', 'Ok', 'Err', 'Self', 'self', 'true', 'false', 'String', 'Vec', 'Option', 'Result'],
  py: ['def', 'return', 'if', 'elif', 'else', 'while', 'for', 'in', 'import', 'from', 'class', 'None', 'True', 'False', 'and', 'or', 'not', 'with', 'as', 'break', 'continue', 'yield', 'lambda'],
  c: ['int', 'char', 'void', 'struct', 'return', 'if', 'else', 'while', 'for', 'const', 'sizeof', 'unsigned', 'static', 'NULL'],
  sql: ['SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'ON', 'GROUP', 'BY', 'ORDER', 'HAVING', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'INDEX', 'BEGIN', 'COMMIT', 'ROLLBACK', 'AND', 'OR', 'NOT', 'NULL', 'AS', 'LIMIT', 'RETURNING', 'CONFLICT', 'DO', 'NOTHING', 'FOR', 'EXPLAIN', 'ANALYZE', 'PRIMARY', 'KEY', 'REFERENCES'],
  shell: ['sudo', 'echo', 'export'],
  yaml: [],
  text: [],
};

function commentRe(lang: CodeLang) {
  if (lang === 'py' || lang === 'shell' || lang === 'yaml') return '#.*$';
  if (lang === 'sql') return '--.*$';
  if (lang === 'text') return '(?:#|//).*$';
  return '//.*$';
}

function highlight(line: string, lang: CodeLang): ReactNode[] {
  const kw = KEYWORDS[lang] ?? [];
  const kwPart = kw.length ? `|\\b(${kw.join('|')})\\b` : '|(?!x)x';
  const re = new RegExp(
    `(${commentRe(lang)})|("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|\`[^\`]*\`)|\\b(\\d+(?:\\.\\d+)*)\\b${kwPart}|\\b([A-Za-z_]\\w*)(?=\\()`,
    lang === 'sql' ? 'gi' : 'g',
  );
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(line))) {
    if (m.index > last) out.push(line.slice(last, m.index));
    const cls = m[1] ? 'tk-com' : m[2] ? 'tk-str' : m[3] ? 'tk-num' : m[4] ? 'tk-kw' : 'tk-fn';
    out.push(
      <span key={k++} className={cls}>
        {m[0]}
      </span>,
    );
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

/* ---------------- Neo «tên» ở cuối dòng ---------------- */

const ANCHOR_RE = /\s*«([\w\-,]+)»\s*$/;

/** Tách các dòng và danh sách neo của từng dòng (neo bị bỏ khỏi phần hiển thị). */
function parseSource(src: string) {
  return src
    .replace(/\n$/, '')
    .split('\n')
    .map((raw) => {
      const m = raw.match(ANCHOR_RE);
      return m ? { text: raw.slice(0, m.index), anchors: m[1].split(',') } : { text: raw, anchors: [] as string[] };
    });
}

/* ---------------- Panel ---------------- */

type Active = { file: string; lines: number[]; anchors?: string[] };

export function CodePanel({ files, active }: { files: CodeFile[]; active?: Active }) {
  const [tab, setTab] = useState(files[0]?.name);
  const [lang, setLang] = useBackendLang();
  const bodyRef = useRef<HTMLDivElement>(null);
  const hasVariants = files.some((f) => f.variants && Object.keys(f.variants).length > 0);

  // Tự chuyển sang file đang chạy
  useEffect(() => {
    if (active?.file && files.some((f) => f.name === active.file)) setTab(active.file);
  }, [active?.file, files]);

  const file = files.find((f) => f.name === tab) ?? files[0];
  const variant = file?.variants?.[lang];
  const missing = Boolean(file?.variants && !variant); // file có nhiều ngôn ngữ nhưng thiếu ngôn ngữ đang chọn
  const shown = variant ?? (file?.variants ? Object.values(file.variants)[0] : undefined);
  const source = shown?.source ?? file?.source ?? '';
  const codeLang: CodeLang = variant ? VARIANT_LANG[lang] : shown ? VARIANT_LANG[(Object.keys(file!.variants!)[0] as BackendLang)] : (file?.lang ?? 'text');
  const lines = parseSource(source);

  // Dòng cần tô sáng: theo neo (file nhiều ngôn ngữ) hoặc theo số dòng (file một ngôn ngữ)
  const isActive = active && active.file === file?.name;
  const hl = new Set<number>();
  if (isActive) {
    if (active.anchors?.length) lines.forEach((l, i) => l.anchors.some((a) => active.anchors!.includes(a)) && hl.add(i + 1));
    else if (!shown) active.lines.forEach((n) => hl.add(n));
  }
  const firstHl = Math.min(...hl);

  // Cuộn dòng đang chạy vào giữa khung (chỉ cuộn trong panel, không cuộn cả trang)
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !Number.isFinite(firstHl)) return;
    const el = body.querySelector<HTMLElement>(`[data-line="${firstHl}"]`);
    if (!el) return;
    const lineTop = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    const top = lineTop - body.clientHeight / 2 + el.clientHeight;
    body.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }, [firstHl, file?.name, lang]);

  if (!file) return null;
  const tabLabel = (f: CodeFile) => f.variants?.[lang]?.file ?? (f.variants ? Object.values(f.variants)[0]?.file : undefined) ?? f.name;

  return (
    <div className="code-panel">
      {hasVariants && (
        <div className="code-langs" role="radiogroup" aria-label="Ngôn ngữ code mẫu">
          {BACKEND_LANGS.map((l) => (
            <button key={l.id} role="radio" aria-checked={lang === l.id} className={`code-lang ${lang === l.id ? 'is-on' : ''}`} onClick={() => setLang(l.id)}>
              {l.label}
            </button>
          ))}
        </div>
      )}
      {files.length > 1 && (
        <div className="code-tabs">
          {files.map((f) => (
            <button
              key={f.name}
              className={`code-tab ${f.name === file.name ? 'is-on' : ''} ${active?.file === f.name ? 'is-running' : ''}`}
              onClick={() => setTab(f.name)}
            >
              {tabLabel(f)}
            </button>
          ))}
        </div>
      )}
      {(file.caption || missing) && (
        <div className="code-caption">
          {file.caption}
          {missing && (
            <span className="code-missing">
              {' '}
              · Chưa có bản {BACKEND_LANGS.find((l) => l.id === lang)?.label}, đang hiện bản {BACKEND_LANGS.find((l) => file.variants?.[l.id])?.label}.
            </span>
          )}
        </div>
      )}
      <div className="code-body" ref={bodyRef}>
        {lines.map((ln, i) => {
          const n = i + 1;
          return (
            <div key={n} data-line={n} className={`code-line ${hl.has(n) ? 'is-hl' : ''}`}>
              <span className="code-ln">{n}</span>
              <span className="code-src">{highlight(ln.text, codeLang)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
