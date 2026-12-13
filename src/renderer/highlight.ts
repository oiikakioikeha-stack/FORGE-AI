import { StreamLanguage } from '@codemirror/language';
import { highlightCode, tagHighlighter, tags as t } from '@lezer/highlight';
import type { Parser } from '@lezer/common';
import { python } from '@codemirror/lang-python';
import { javascript } from '@codemirror/lang-javascript';
import { java } from '@codemirror/lang-java';
import { cpp } from '@codemirror/lang-cpp';
import { rust } from '@codemirror/lang-rust';
import { php } from '@codemirror/lang-php';
import { sql } from '@codemirror/lang-sql';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { go } from '@codemirror/legacy-modes/mode/go';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { csharp, kotlin, scala, dart, objectiveC } from '@codemirror/legacy-modes/mode/clike';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { swift } from '@codemirror/legacy-modes/mode/swift';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { xml } from '@codemirror/legacy-modes/mode/xml';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { groovy } from '@codemirror/legacy-modes/mode/groovy';
import { diff } from '@codemirror/legacy-modes/mode/diff';

/** Classes CSS por tipo de trecho (as cores ficam em styles.css). */
const forgeHighlighter = tagHighlighter([
  { tag: t.comment, class: 'tok-comment' },
  { tag: t.keyword, class: 'tok-keyword' },
  { tag: [t.string, t.docString, t.character], class: 'tok-string' },
  { tag: [t.regexp, t.escape, t.special(t.string)], class: 'tok-string2' },
  { tag: t.number, class: 'tok-number' },
  { tag: [t.bool, t.null, t.atom, t.literal], class: 'tok-atom' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.function(t.definition(t.propertyName))], class: 'tok-fn' },
  { tag: [t.typeName, t.className, t.namespace], class: 'tok-type' },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], class: 'tok-def' },
  { tag: [t.propertyName, t.attributeName], class: 'tok-prop' },
  { tag: [t.macroName, t.meta, t.labelName, t.annotation], class: 'tok-meta' },
  { tag: t.tagName, class: 'tok-tag' },
  { tag: t.special(t.variableName), class: 'tok-self' },
  { tag: t.variableName, class: 'tok-var' },
  { tag: t.operator, class: 'tok-operator' },
  { tag: t.punctuation, class: 'tok-punctuation' },
  { tag: t.heading, class: 'tok-heading' },
  { tag: [t.link, t.url], class: 'tok-link' },
  { tag: t.strong, class: 'tok-strong' },
  { tag: t.emphasis, class: 'tok-emphasis' },
  { tag: t.inserted, class: 'tok-inserted' },
  { tag: t.deleted, class: 'tok-deleted' },
  { tag: t.invalid, class: 'tok-invalid' },
]);

// As linguagens são montadas só quando aparecem pela primeira vez.
const makers: Record<string, () => Parser> = {
  python: () => python().language.parser,
  javascript: () => javascript({ jsx: true }).language.parser,
  jsx: () => javascript({ jsx: true }).language.parser,
  typescript: () => javascript({ typescript: true }).language.parser,
  tsx: () => javascript({ typescript: true, jsx: true }).language.parser,
  java: () => java().language.parser,
  c: () => cpp().language.parser,
  cpp: () => cpp().language.parser,
  rust: () => rust().language.parser,
  php: () => php({ plain: true }).language.parser,
  sql: () => sql().language.parser,
  html: () => html().language.parser,
  vue: () => html().language.parser,
  svelte: () => html().language.parser,
  css: () => css().language.parser,
  scss: () => css().language.parser,
  json: () => json().language.parser,
  markdown: () => markdown().language.parser,
  lua: () => StreamLanguage.define(lua).parser,
  go: () => StreamLanguage.define(go).parser,
  bash: () => StreamLanguage.define(shell).parser,
  powershell: () => StreamLanguage.define(powerShell).parser,
  csharp: () => StreamLanguage.define(csharp).parser,
  kotlin: () => StreamLanguage.define(kotlin).parser,
  scala: () => StreamLanguage.define(scala).parser,
  dart: () => StreamLanguage.define(dart).parser,
  objectivec: () => StreamLanguage.define(objectiveC).parser,
  ruby: () => StreamLanguage.define(ruby).parser,
  swift: () => StreamLanguage.define(swift).parser,
  yaml: () => StreamLanguage.define(yaml).parser,
  toml: () => StreamLanguage.define(toml).parser,
  xml: () => StreamLanguage.define(xml).parser,
  properties: () => StreamLanguage.define(properties).parser,
  ini: () => StreamLanguage.define(properties).parser,
  dockerfile: () => StreamLanguage.define(dockerFile).parser,
  groovy: () => StreamLanguage.define(groovy).parser,
  diff: () => StreamLanguage.define(diff).parser,
};
const cache = new Map<string, Parser | null>();

function parserFor(lang: string): Parser | null {
  if (cache.has(lang)) return cache.get(lang)!;
  let p: Parser | null = null;
  try {
    p = makers[lang]?.() ?? null;
  } catch {
    p = null;
  }
  cache.set(lang, p);
  return p;
}

/** Linguagens que sabemos colorir. */
export const supportedLanguages = (): string[] => Object.keys(makers);

/** Código colorido como nós do DOM (trechos <span class="tok-…">). Devolve null se não houver como colorir. */
export function highlightToNodes(code: string, lang: string): Node[] | null {
  const parser = parserFor(lang);
  if (!parser || code.length > 150_000) return null;
  try {
    const tree = parser.parse(code);
    const nodes: Node[] = [];
    highlightCode(
      code,
      tree,
      forgeHighlighter,
      (text, classes) => {
        if (!classes) nodes.push(document.createTextNode(text));
        else {
          const s = document.createElement('span');
          s.className = classes;
          s.textContent = text;
          nodes.push(s);
        }
      },
      () => nodes.push(document.createTextNode('\n')),
    );
    return nodes;
  } catch {
    return null;
  }
}
