export interface ApiOk<T> { ok: true; data: T }
export interface ApiErr { ok: false; error: string }

declare global {
  interface Window {
    forge: {
      invoke(channel: string, payload?: unknown): Promise<ApiOk<unknown> | ApiErr>;
      listen(channel: string, cb: (data: any) => void): () => void;
    };
  }
}

/** Calls the main process; throws Error(message) when the main process reports a failure. */
export async function api<T = unknown>(channel: string, payload?: unknown): Promise<T> {
  const r = await window.forge.invoke(channel, payload);
  if (!r.ok) throw new Error(r.error);
  return r.data as T;
}

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, any>;

/** Tiny hyperscript helper. Strings become text nodes, so untrusted text is never parsed as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') (el as any).value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;

export function toast(msg: string, kind: 'info' | 'good' | 'bad' = 'info', ms = 4200): void {
  const t = h('div', { class: `toast ${kind === 'info' ? '' : kind}` }, msg);
  $('#toast-root').append(t);
  setTimeout(() => t.remove(), ms);
}

export function modal(opts: { title: string; body: Node; actions: { label: string; kind?: 'primary' | 'danger' | ''; onClick: () => void | Promise<void> }[]; onClose?: () => void }): () => void {
  const root = $('#modal-root');
  const close = () => {
    back.remove();
    opts.onClose?.();
  };
  const foot = h(
    'div',
    { class: 'm-foot' },
    opts.actions.map((a) =>
      h('button', { class: `btn ${a.kind ?? ''}`, onclick: async () => { await a.onClick(); close(); } }, a.label),
    ),
  );
  const back = h('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'modal' }, h('h4', {}, opts.title), h('div', { class: 'm-body' }, opts.body), foot));
  root.append(back);
  (foot.querySelector('.btn.primary') as HTMLElement | null)?.focus();
  return close;
}

export function confirmDialog(title: string, text: string, okLabel = 'Confirmar', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v: boolean) => { if (!done) { done = true; resolve(v); } };
    modal({
      title,
      body: h('div', {}, text),
      actions: [
        { label: 'Cancelar', onClick: () => fin(false) },
        { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: () => fin(true) },
      ],
      onClose: () => fin(false),
    });
  });
}

const ICONS: Record<string, string> = {
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  code: '<path d="m8 8-5 4 5 4M16 8l5 4-5 4M14 5l-4 14"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  send: '<path d="m22 2-11 11M22 2l-7 20-4-9-9-4z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  paperclip: '<path d="m21 11-9 9a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  save: '<path d="M5 3h11l3 3v15H5zM8 3v6h7V3M8 21v-7h8v7"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2"/>',
};
export function icon(name: keyof typeof ICONS | string): SVGElement {
  const wrap = document.createElement('span');
  wrap.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
  return wrap.firstElementChild as SVGElement;
}

export function fmtTime(ts: number): string {
  return new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Safe markdown-lite renderer: builds DOM nodes (no innerHTML), so model output cannot inject markup. */
export function renderMarkdown(src: string): HTMLElement {
  const root = h('div');
  const lines = src.split('\n');
  let i = 0;
  let para: string[] = [];
  const flushPara = () => {
    if (!para.length) return;
    root.append(h('p', {}, inline(para.join('\n'))));
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^```\s*([\w+#.-]*)\s*$/);
    if (fence) {
      flushPara();
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) code.push(lines[i++]);
      i++;
      const text = code.join('\n');
      const copy = h('button', { class: 'icon-btn', title: 'Copiar', onclick: () => { void navigator.clipboard.writeText(text); toast('Copiado.', 'good', 1500); } }, icon('copy'));
      root.append(h('div', { class: 'codeblock' }, h('div', { class: 'cb-head' }, h('span', {}, fence[1] || 'código'), copy), h('pre', {}, text)));
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      flushPara();
      const ul = h('ul');
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) ul.append(h('li', {}, inline(lines[i++].replace(/^\s*[-*]\s+/, ''))));
      root.append(ul);
      continue;
    }
    if (/^---+\s*$/.test(line)) {
      flushPara();
      root.append(h('hr'));
      i++;
      continue;
    }
    if (!line.trim()) flushPara();
    else para.push(line);
    i++;
  }
  flushPara();
  return root;
}

function inline(text: string): Node[] {
  const out: Node[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    out.push(tok.startsWith('`') ? h('code', { class: 'inline' }, tok.slice(1, -1)) : h('strong', {}, tok.slice(2, -2)));
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

/** Hides <forge:file> bodies while streaming so the chat shows a short placeholder instead of raw files. */
export function stripActions(text: string): string {
  let t = text.replace(/<forge:file\s+path="([^"]+)"\s*>[\s\S]*?<\/forge:file>/g, (_m, p) => `\n\n\`\`\`\n📄 arquivo: ${p}\n\`\`\`\n\n`);
  t = t.replace(/<forge:file\s+path="([^"]+)"\s*>[\s\S]*$/, (_m, p) => `\n\n\`\`\`\n✍ escrevendo ${p}…\n\`\`\``);
  t = t.replace(/<forge:run>([\s\S]*?)<\/forge:run>/g, (_m, c) => `\n\n\`\`\`\n$ ${String(c).trim()}\n\`\`\`\n\n`);
  t = t.replace(/<forge:run>[\s\S]*$/, '');
  t = t.replace(/<forge:?[^>]*$/, '');
  return t.trim();
}
