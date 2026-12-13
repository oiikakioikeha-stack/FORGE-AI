/**
 * Analisa o texto que a IA devolve: separa explicações de blocos de código e descobre o nome de
 * cada arquivo. Módulo puro (sem DOM nem Node), usado pela interface e pelos testes.
 */
export interface TextSegment {
  type: 'text';
  text: string;
}
export interface CodeSegment {
  type: 'code';
  /** Linguagem normalizada (ex.: "python", "javascript", "csharp"); vazia se desconhecida. */
  lang: string;
  filename: string | null;
  code: string;
  /** false enquanto a IA ainda está escrevendo o bloco. */
  closed: boolean;
}
export type Segment = TextSegment | CodeSegment;

const ALIASES: Record<string, string> = {
  py: 'python', python3: 'python', py3: 'python',
  js: 'javascript', node: 'javascript', nodejs: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  'c#': 'csharp', cs: 'csharp', kt: 'kotlin', kts: 'kotlin', rs: 'rust', rb: 'ruby',
  sh: 'bash', zsh: 'bash', shell: 'bash', console: 'bash', terminal: 'bash',
  ps1: 'powershell', psm1: 'powershell', pwsh: 'powershell', ps: 'powershell',
  yml: 'yaml', md: 'markdown', htm: 'html', golang: 'go', docker: 'dockerfile',
  'objective-c': 'objectivec', objc: 'objectivec', gradle: 'groovy', luau: 'lua',
  plaintext: 'text', txt: 'text', plain: 'text', jsonc: 'json', batch: 'bat', cmd: 'bat',
};
const KNOWN = new Set([
  'python', 'javascript', 'typescript', 'tsx', 'jsx', 'java', 'c', 'cpp', 'csharp', 'go', 'rust', 'php', 'ruby', 'swift', 'kotlin', 'lua',
  'sql', 'html', 'css', 'scss', 'less', 'json', 'yaml', 'toml', 'xml', 'bash', 'powershell', 'bat', 'markdown', 'text', 'diff', 'groovy',
  'dart', 'scala', 'properties', 'ini', 'makefile', 'cmake', 'dockerfile', 'glsl', 'mcfunction', 'r', 'perl', 'haskell', 'vue', 'svelte',
  'objectivec', 'asm', 'nginx', 'protobuf', 'http', 'graphql', 'csv', 'gdscript', 'patch', 'zig', 'elixir', 'clojure', 'lisp', 'julia',
]);
const EXT_LANG: Record<string, string> = {
  py: 'python', pyw: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx',
  java: 'java', kt: 'kotlin', kts: 'kotlin', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'csharp', go: 'go',
  rs: 'rust', php: 'php', rb: 'ruby', swift: 'swift', lua: 'lua', sql: 'sql', html: 'html', htm: 'html', css: 'css', scss: 'scss',
  json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'toml', xml: 'xml', sh: 'bash', bash: 'bash', ps1: 'powershell', bat: 'bat', cmd: 'bat',
  md: 'markdown', txt: 'text', gradle: 'groovy', properties: 'properties', ini: 'ini', cfg: 'ini', dart: 'dart', scala: 'scala', r: 'r',
  vue: 'vue', svelte: 'svelte', gd: 'gdscript', mcfunction: 'mcfunction', glsl: 'glsl', csv: 'csv', zig: 'zig', lock: 'text',
};
const LANG_EXT: Record<string, string> = {
  python: 'py', javascript: 'js', typescript: 'ts', tsx: 'tsx', jsx: 'jsx', java: 'java', kotlin: 'kt', c: 'c', cpp: 'cpp', csharp: 'cs',
  go: 'go', rust: 'rs', php: 'php', ruby: 'rb', swift: 'swift', lua: 'lua', sql: 'sql', html: 'html', css: 'css', scss: 'scss',
  json: 'json', yaml: 'yml', toml: 'toml', xml: 'xml', bash: 'sh', powershell: 'ps1', bat: 'bat', markdown: 'md', text: 'txt',
  groovy: 'gradle', properties: 'properties', ini: 'ini', dart: 'dart', scala: 'scala', r: 'r', vue: 'vue', svelte: 'svelte',
  gdscript: 'gd', mcfunction: 'mcfunction', glsl: 'glsl', diff: 'diff', objectivec: 'm', haskell: 'hs', perl: 'pl', zig: 'zig',
};
const LABELS: Record<string, string> = {
  python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript', tsx: 'TSX', jsx: 'JSX', java: 'Java', kotlin: 'Kotlin', c: 'C',
  cpp: 'C++', csharp: 'C#', go: 'Go', rust: 'Rust', php: 'PHP', ruby: 'Ruby', swift: 'Swift', lua: 'Lua', sql: 'SQL', html: 'HTML',
  css: 'CSS', scss: 'SCSS', json: 'JSON', yaml: 'YAML', toml: 'TOML', xml: 'XML', bash: 'Shell', powershell: 'PowerShell', bat: 'Batch',
  markdown: 'Markdown', text: 'Texto', groovy: 'Gradle/Groovy', properties: 'Properties', dockerfile: 'Dockerfile', gdscript: 'GDScript',
  mcfunction: 'mcfunction', diff: 'Diff', dart: 'Dart', scala: 'Scala', glsl: 'GLSL',
};
/** Blocos nessas linguagens são, em geral, comandos ou saídas, não arquivos para salvar. */
const NOT_FILES = new Set(['bash', 'powershell', 'bat', 'text', 'diff', 'patch', 'http', 'csv']);
const SPECIAL_FILES = new Set(['dockerfile', 'makefile', 'cmakelists.txt', 'procfile', 'gemfile', 'rakefile', 'license', '.gitignore', '.dockerignore', '.env.example', '.editorconfig']);

export function normalizeLang(raw: string): string {
  const k = raw.trim().toLowerCase();
  return ALIASES[k] ?? k;
}
export function langLabel(lang: string): string {
  return LABELS[lang] ?? (lang ? lang.charAt(0).toUpperCase() + lang.slice(1) : 'Código');
}
export function langFromFilename(name: string): string {
  const base = name.split('/').pop() ?? name;
  const low = base.toLowerCase();
  if (low === 'dockerfile') return 'dockerfile';
  if (low === 'makefile') return 'makefile';
  const ext = low.includes('.') ? low.split('.').pop()! : '';
  return EXT_LANG[ext] ?? '';
}

/** Remove aspas, "./", unidades de disco e "..": o resultado sempre é um caminho relativo seguro. */
export function safePath(name: string): string {
  const parts = name
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..' && !/^[A-Za-z]:$/.test(p))
    .map((p) => p.replace(/[<>:"|?*\u0000-\u001f]/g, '_'));
  return parts.join('/');
}

export function looksLikeFile(tok: string): boolean {
  const t = tok.trim();
  if (!t || t.length > 120) return false;
  if (SPECIAL_FILES.has(t.toLowerCase().split('/').pop()!)) return true;
  return /^(?:[\w@.+-]+[/\\])*[\w@.+-]+\.[A-Za-z0-9]{1,10}$/.test(t) && !/^\d+(\.\d+)+$/.test(t);
}
const isLangToken = (tok: string) => {
  const k = tok.toLowerCase();
  return k in ALIASES || KNOWN.has(k);
};

export function parseInfo(info: string): { lang: string; filename: string | null } {
  let rest = info.trim();
  let filename: string | null = null;
  const kv = /\b(?:title|filename|file|path|name)\s*[=:]\s*(?:"([^"]+)"|'([^']+)'|([^\s"']+))/i.exec(rest);
  if (kv) {
    const f = kv[1] ?? kv[2] ?? kv[3];
    if (looksLikeFile(f)) {
      filename = f;
      rest = rest.replace(kv[0], ' ');
    }
  }
  rest = rest.replace(/\{[^}]*\}/g, ' ').trim();
  let lang = '';
  for (let tok of rest.split(/\s+/).filter(Boolean)) {
    tok = tok.replace(/^(\/\/|#|--|\/\*|<!--)+/, '').replace(/(\*\/|-->)+$/, '').replace(/[,;]+$/, '');
    if (!tok) continue;
    const colon = /^([\w#+.-]+):(.+)$/.exec(tok);
    if (colon && !filename && looksLikeFile(colon[2]) && (isLangToken(colon[1]) || !lang)) {
      if (!lang) lang = normalizeLang(colon[1]);
      filename = colon[2];
      continue;
    }
    if (!lang && isLangToken(tok)) {
      lang = normalizeLang(tok);
      continue;
    }
    if (!filename && looksLikeFile(tok)) {
      filename = tok;
      continue;
    }
    if (!lang && /^[\w#+.-]+$/.test(tok)) lang = normalizeLang(tok);
  }
  const clean = filename ? safePath(filename) : '';
  if (!lang && clean) lang = langFromFilename(clean);
  return { lang, filename: clean || null };
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/;

/** Há uma cerca de código aberta (sem fechar) no final do texto? */
export function endsInsideFence(text: string): boolean {
  let open: { ch: string; len: number } | null = null;
  for (const line of text.split('\n')) {
    const m = FENCE_OPEN.exec(line);
    if (!m) continue;
    if (!open) open = { ch: m[1][0], len: m[1].length };
    else if (m[1][0] === open.ch && m[1].length >= open.len && m[2].trim() === '') open = null;
  }
  return open !== null;
}

function fileFromHeading(line: string): string | null {
  const t = line.trim();
  if (!t || t.length > 140) return null;
  const s = t.replace(/^#{1,6}\s*/, '').replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '');
  const marked = [...s.matchAll(/(?:\*\*|`)([\w@.+/\\-]+\.[A-Za-z0-9]{1,10}|[A-Za-z]*file)(?:\*\*|`)/g)].map((m) => m[1]).filter(looksLikeFile);
  if (marked.length === 1) return marked[0];
  if (marked.length > 1) return null;
  const bare = /^(?:(?:arquivo|file|nome|filename|caminho|path)\s*:?\s*)?([\w@.+/\\-]+\.[A-Za-z0-9]{1,10})\s*:?\s*$/i.exec(s);
  return bare && looksLikeFile(bare[1]) ? bare[1] : null;
}

function fileFromFirstLine(code: string, lang: string): string | null {
  const first = code.split('\n').find((l) => l.trim() !== '');
  if (!first) return null;
  const m = /^\s*(?:\/\/|#|--|;|\/\*+|<!--)\s*(?:file(?:name)?|arquivo|path|caminho)?\s*:?\s*([\w@.+/\\-]+\.[A-Za-z0-9]{1,10})\s*(?:\*+\/|-->)?\s*$/i.exec(first);
  if (!m || !looksLikeFile(m[1])) return null;
  const byExt = langFromFilename(m[1]);
  return !lang || !byExt || byExt === lang || (lang === 'javascript' && byExt === 'jsx') ? m[1] : null;
}

/** Divide a resposta em texto e blocos de código (inclusive um bloco ainda aberto, durante a escrita). */
export function parseMessage(src: string): Segment[] {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const out: Segment[] = [];
  let text: string[] = [];
  const flushText = () => {
    const t = text.join('\n');
    if (t.trim() !== '') out.push({ type: 'text', text: t.replace(/^\n+|\n+$/g, '') });
    text = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE_OPEN.exec(lines[i]);
    if (!m) {
      text.push(lines[i]);
      continue;
    }
    const fenceCh = m[1][0];
    const fenceLen = m[1].length;
    const body: string[] = [];
    let closed = false;
    for (i++; i < lines.length; i++) {
      const c = FENCE_OPEN.exec(lines[i]);
      if (c && c[1][0] === fenceCh && c[1].length >= fenceLen && c[2].trim() === '') {
        closed = true;
        break;
      }
      body.push(lines[i]);
    }
    const info = parseInfo(m[2]);
    const code = body.join('\n');
    let filename = info.filename;
    const lang = info.lang;
    // Nome do arquivo no título logo acima do bloco (modelos pequenos costumam fazer isso).
    if (!filename && !NOT_FILES.has(lang)) {
      const prev = text.slice();
      while (prev.length && prev[prev.length - 1].trim() === '') prev.pop();
      const cand = prev.length ? fileFromHeading(prev[prev.length - 1]) : null;
      if (cand) {
        const byExt = langFromFilename(cand);
        if (!lang || !byExt || byExt === lang) filename = safePath(cand) || null;
      }
    }
    if (!filename && !NOT_FILES.has(lang)) {
      const c = fileFromFirstLine(code, lang);
      if (c) filename = safePath(c) || null;
    }
    flushText();
    out.push({ type: 'code', lang: lang || (filename ? langFromFilename(filename) : ''), filename, code, closed });
  }
  flushText();
  return out;
}

/** Nome sugerido para salvar um bloco. */
export function suggestFilename(seg: CodeSegment, index = 1): string {
  if (seg.filename) return seg.filename.split('/').pop()!;
  if (seg.lang === 'dockerfile') return 'Dockerfile';
  if (seg.lang === 'makefile') return 'Makefile';
  const ext = LANG_EXT[seg.lang] ?? 'txt';
  return index > 1 ? `codigo-${index}.${ext}` : `codigo.${ext}`;
}

export interface OutputFile {
  name: string;
  content: string;
  lang: string;
}

/**
 * Arquivos de uma resposta, para "Salvar tudo". Usa os blocos fechados com nome; se nenhum tiver nome,
 * aproveita os blocos de linguagens de programação. Se um nome se repete, vale a versão mais recente.
 */
export function extractFiles(segments: Segment[]): OutputFile[] {
  const blocks = segments.filter((s): s is CodeSegment => s.type === 'code' && s.closed && s.code.trim() !== '');
  const named = blocks.filter((b) => b.filename);
  const chosen: { name: string; seg: CodeSegment }[] = [];
  if (named.length) {
    for (const b of named) chosen.push({ name: b.filename!, seg: b });
  } else {
    let n = 0;
    for (const b of blocks) {
      if (NOT_FILES.has(b.lang)) continue;
      chosen.push({ name: suggestFilename(b, ++n), seg: b });
    }
  }
  const order: string[] = [];
  const byName = new Map<string, OutputFile>();
  for (const c of chosen) {
    const key = c.name.toLowerCase();
    if (!byName.has(key)) order.push(key);
    byName.set(key, { name: c.name, content: c.seg.code.endsWith('\n') ? c.seg.code : c.seg.code + '\n', lang: c.seg.lang });
  }
  return order.map((k) => byName.get(k)!);
}

/**
 * Junta o texto de uma resposta cortada com a continuação pedida depois, sem duplicar a cerca de
 * código nem a linha em que a primeira parte parou.
 */
export function mergeContinuation(prev: string, cont: string): string {
  let c = cont.replace(/^\n+/, (m) => (prev.endsWith('\n') ? '' : m));
  if (endsInsideFence(prev)) {
    const first = c.split('\n', 1)[0];
    if (FENCE_OPEN.test(first) && first.replace(/^[\s`~]+/, '').trim() !== '') c = c.slice(first.length).replace(/^\n/, '');
  }
  const lastLine = prev.split('\n').filter((l) => l.trim() !== '').pop()?.trim() ?? '';
  const firstLine = c.split('\n', 1)[0].trim();
  if (lastLine.length > 3 && firstLine === lastLine) c = c.slice(c.indexOf('\n') < 0 ? c.length : c.indexOf('\n') + 1);
  if (!prev.endsWith('\n') && !c.startsWith('\n') && c !== '') return prev + '\n' + c;
  return prev + c;
}

/** Título curto para a conversa, tirado do primeiro pedido: corta numa palavra inteira e marca com "…". */
export function titleFromRequest(text: string, max = 56): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return 'Nova conversa';
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  const base = space >= Math.floor(max / 2) ? cut.slice(0, space) : cut;
  return base.replace(/[\s,;:.\-–(]+$/, '') + '…';
}
