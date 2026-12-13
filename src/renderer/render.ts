import { CodeSegment, Segment, langLabel, parseMessage, suggestFilename } from '../core/blocks';
import { api, copyText, h, icon, toast } from './dom';
import { highlightToNodes } from './highlight';

/**
 * Tudo aqui constrói nós do DOM com textContent: o texto da IA nunca é interpretado como HTML.
 */

// ---- texto (markdown simplificado) -------------------------------------------------------------
function inline(text: string): Node[] {
  const out: Node[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|(?<![\w*])\*[^*\s][^*\n]*\*(?![\w*])|\[[^\]\n]+\]\(https:\/\/[^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith('`')) out.push(h('code', { class: 'inline' }, tok.slice(1, -1)));
    else if (tok.startsWith('**')) out.push(h('strong', {}, tok.slice(2, -2)));
    else if (tok.startsWith('[')) {
      const mm = /^\[([^\]]+)\]\((https:\/\/[^)\s]+)\)$/.exec(tok)!;
      out.push(h('a', { href: mm[2], target: '_blank', rel: 'noopener noreferrer' }, mm[1]));
    } else out.push(h('em', {}, tok.slice(1, -1)));
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

const LIST_ITEM = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

export function renderText(src: string): HTMLElement {
  const root = h('div', { class: 'md' });
  const lines = src.split('\n');
  let i = 0;
  let para: string[] = [];
  const flush = () => {
    if (para.length) root.append(h('p', {}, inline(para.join('\n'))));
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    const head = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (head) {
      flush();
      root.append(h(`h${Math.min(6, head[1].length + 2)}` as 'h3', {}, inline(head[2])));
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      root.append(h('hr'));
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flush();
      const q: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
      root.append(h('blockquote', {}, inline(q.join('\n'))));
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flush();
      const header = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      root.append(
        h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, header.map((c) => h('th', {}, inline(c))))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, inline(c)))))))),
      );
      continue;
    }
    if (LIST_ITEM.test(line)) {
      flush();
      // listas (com um nível de aninhamento por recuo)
      const items: { indent: number; ordered: boolean; text: string }[] = [];
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]);
        if (m) items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), text: m[3] });
        else if (items.length && /^\s{2,}\S/.test(lines[i]) && !LIST_ITEM.test(lines[i])) items[items.length - 1].text += '\n' + lines[i].trim();
        else break;
        i++;
      }
      root.append(buildList(items));
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line);
    i++;
  }
  flush();
  return root;
}

function buildList(items: { indent: number; ordered: boolean; text: string }[]): HTMLElement {
  const base = items[0].indent;
  const stack: { el: HTMLElement; indent: number }[] = [];
  const mk = (ordered: boolean): HTMLElement => h(ordered ? 'ol' : 'ul');
  const top = mk(items[0].ordered);
  stack.push({ el: top, indent: base });
  for (const it of items) {
    while (stack.length > 1 && it.indent < stack[stack.length - 1].indent) stack.pop();
    let cur = stack[stack.length - 1];
    if (it.indent > cur.indent + 1) {
      const parentLi = cur.el.lastElementChild as HTMLElement | null;
      const sub = mk(it.ordered);
      (parentLi ?? cur.el).append(sub);
      cur = { el: sub, indent: it.indent };
      stack.push(cur);
    }
    cur.el.append(h('li', {}, inline(it.text)));
  }
  return top;
}

// ---- blocos de código ---------------------------------------------------------------------------
export interface CodeCardOptions {
  /** Posição do bloco na resposta; só serve para sugerir nomes de arquivo ("codigo-2.py"). */
  index: number;
  /** A mensagem já terminou, mas este bloco ficou sem fechamento (resposta cortada). */
  incomplete?: boolean;
}

export function codeCard(seg: CodeSegment, opts: CodeCardOptions): HTMLElement {
  const settled = seg.closed || !!opts.incomplete;
  const name = suggestFilename(seg, opts.index);
  const pre = h('pre', {});
  const codeEl = h('code', {});
  pre.append(codeEl);
  // Só colore blocos já prontos: enquanto a IA escreve, o texto chega em pedaços e recolorir tudo a cada pedaço seria desperdício.
  const nodes = settled ? highlightToNodes(seg.code, seg.lang) : null;
  if (nodes) codeEl.replaceChildren(...nodes);
  else codeEl.textContent = seg.code;

  const copy = h('button', { class: 'btn small ghost', type: 'button', title: 'Copiar o código', onclick: () => {
    void copyText(seg.code).then(() => toast('Código copiado.', 'good', 1600), () => toast('Não consegui copiar.', 'bad'));
  } }, icon('copy'), 'Copiar');
  const save = h('button', { class: 'btn small ghost', type: 'button', title: `Salvar como ${name}`, onclick: async () => {
    try {
      const p = await api<string | null>('file:saveText', { name, content: seg.code.endsWith('\n') ? seg.code : seg.code + '\n' });
      if (p) toast(`Salvo em ${p}`, 'good', 5000);
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  } }, icon('save'), 'Salvar');

  return h('div', { class: `codeblock${settled ? '' : ' open'}`, dataset: { lang: seg.lang || 'text' } },
    h('div', { class: 'cb-head' },
      h('span', { class: 'cb-lang' }, langLabel(seg.lang)),
      seg.filename ? h('span', { class: 'cb-file', title: seg.filename }, icon('file'), seg.filename) : null,
      opts.incomplete && !seg.closed ? h('span', { class: 'cb-cut', title: 'A resposta parou no meio deste arquivo. Use "Continuar de onde parou".' }, 'incompleto') : null,
      h('span', { class: 'spacer' }),
      settled ? h('div', { class: 'cb-actions' }, copy, save) : h('span', { class: 'cb-writing' }, 'escrevendo…')),
    pre);
}

// ---- mensagem inteira ---------------------------------------------------------------------------
/** Identifica o conteúdo de um trecho: se a chave não mudou, o nó que já está na tela é mantido. */
const keyOf = (s: Segment, n: number, finished: boolean): string => {
  if (s.type === 'text') return `t:${s.text}`;
  if (s.closed || finished) return `c:${s.closed ? 1 : 0}:${s.lang}:${s.filename ?? ''}:${n}:${s.code}`;
  return `open:${s.lang}:${s.filename ?? ''}:${n}`; // bloco em escrita: o texto é atualizado no lugar
};

/**
 * Atualiza `container` para refletir `segments`, mexendo só no que mudou (assim blocos prontos
 * não são recoloridos a cada pedaço de texto e a rolagem interna deles não volta ao topo).
 * `finished`: a mensagem terminou; blocos sem fechamento viram "incompleto" em vez de "escrevendo…".
 */
export function renderSegments(container: HTMLElement, segments: Segment[], finished = false): void {
  let codeIndex = 0;
  segments.forEach((seg, i) => {
    if (seg.type === 'code') codeIndex++;
    const key = keyOf(seg, codeIndex, finished);
    const existing = container.children[i] as HTMLElement | undefined;
    if (existing && existing.dataset.key === key) {
      if (seg.type === 'code' && !seg.closed && !finished) {
        const codeEl = existing.querySelector('code');
        const pre = existing.querySelector('pre');
        if (codeEl && codeEl.textContent !== seg.code) {
          const follow = !!pre && pre.scrollHeight - pre.scrollTop - pre.clientHeight < 60;
          codeEl.textContent = seg.code;
          if (follow && pre) pre.scrollTop = pre.scrollHeight;
        }
      }
      return;
    }
    const node = seg.type === 'text' ? renderText(seg.text) : codeCard(seg, { index: codeIndex, incomplete: finished && !seg.closed });
    node.dataset.key = key;
    if (existing) existing.replaceWith(node);
    else container.append(node);
  });
  while (container.children.length > segments.length) container.lastElementChild!.remove();
}

export function renderMessageBody(container: HTMLElement, text: string, finished = false): Segment[] {
  const segs = parseMessage(text);
  renderSegments(container, segs, finished);
  return segs;
}
