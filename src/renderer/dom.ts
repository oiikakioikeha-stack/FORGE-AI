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

/** Chama o processo principal; lança Error(mensagem) quando ele informa uma falha. */
export async function api<T = unknown>(channel: string, payload?: unknown): Promise<T> {
  const r = await window.forge.invoke(channel, payload);
  if (!r.ok) throw new Error(r.error);
  return r.data as T;
}

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, any>;

/** Mini hyperscript. Strings viram nós de texto, então texto não confiável nunca é interpretado como HTML. */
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

/** Copia para a área de transferência pelo processo principal (não depende de a janela ter foco). */
export async function copyText(text: string): Promise<void> {
  await api('clipboard:write', text);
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
    opts.actions.map((a) => h('button', { class: `btn ${a.kind ?? ''}`, onclick: async () => { await a.onClick(); close(); } }, a.label)),
  );
  const back = h('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'modal' }, h('h4', {}, opts.title), h('div', { class: 'm-body' }, opts.body), foot));
  root.append(back);
  (foot.querySelector('.btn.primary, .btn.danger') as HTMLElement | null)?.focus();
  return close;
}

export function confirmDialog(title: string, text: string, okLabel = 'Confirmar', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v: boolean) => { if (!done) { done = true; resolve(v); } };
    modal({
      title,
      body: h('div', { style: 'white-space:pre-wrap' }, text),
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
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  send: '<path d="m22 2-11 11M22 2l-7 20-4-9-9-4z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  save: '<path d="M5 3h11l3 3v15H5zM8 3v6h7V3M8 21v-7h8v7"/>',
  download: '<path d="M12 3v12m0 0-4-4m4 4 4-4M4 20h16"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  alert: '<path d="M12 9v4m0 4h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  cloud: '<path d="M7 18a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  sparkles: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
};
export function icon(name: keyof typeof ICONS | string): SVGElement {
  const wrap = document.createElement('span');
  wrap.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ''}</svg>`; // constante interna, nunca texto externo
  return wrap.firstElementChild as SVGElement;
}

export function fmtTime(ts: number): string {
  return new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 MB';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} GB`;
  return `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
}
export function fmtSpeed(bps: number): string {
  return bps > 0 ? `${(bps / 1024 ** 2).toFixed(1).replace('.', ',')} MB/s` : '';
}
export function fmtEta(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return '';
  if (sec < 60) return 'menos de 1 min';
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
