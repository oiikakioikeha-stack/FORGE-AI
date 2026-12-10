import { $, api, confirmDialog, fmtTime, h, icon, modal, renderMarkdown, stripActions, toast } from './dom';
import { Conversation, Problem, log, state } from './state';

interface MsgRow { id: number; role: 'user' | 'assistant' | 'system'; content: string; model: string | null; created_at: number }
interface Live {
  convId: number;
  body: HTMLElement;
  steps: HTMLElement;
  status: HTMLElement;
  text: string;
}

let root: HTMLElement;
let convs: Conversation[] = [];
let activeConv: number | null = null;
let live: Live | null = null;
let busy = false;

let listEl: HTMLElement;
let msgsEl: HTMLElement;
let inputEl: HTMLTextAreaElement;
let sendBtn: HTMLButtonElement;
let chipsEl: HTMLElement;

export function initChat(container: HTMLElement): void {
  root = container;
  window.forge.listen('chat:event', onEvent);
  window.forge.listen('chat:done', onDone);
  window.forge.listen('approval:request', onApproval);
  document.addEventListener('forge:context-changed', renderChips);
  render();
}

function render(): void {
  root.replaceChildren();
  if (!state.project) {
    root.append(
      h('div', { class: 'empty', style: 'margin:auto;max-width:460px' },
        h('h2', { style: 'color:var(--text);margin:0 0 8px' }, 'Bem-vindo ao Forge AI'),
        h('p', {}, 'Abra a pasta de um projeto (ou crie uma pasta vazia) para começar. A IA só enxerga o que estiver dentro dela.'),
        h('button', { class: 'btn primary', onclick: () => document.dispatchEvent(new CustomEvent('forge:pick-project')) }, icon('folder'), 'Abrir pasta do projeto'),
        h('p', { class: 'note', style: 'margin-top:18px' }, 'Antes de conversar, configure ao menos um provedor em Configurações (chave de API) ou use um modelo local com o Ollama.'),
      ),
    );
    return;
  }
  listEl = h('div', { class: 'side-list' });
  msgsEl = h('div', { id: 'messages' });
  chipsEl = h('div', { class: 'ctx-chips' });
  inputEl = h('textarea', { rows: 1, placeholder: 'Descreva o que você quer criar, corrigir ou analisar…', 'aria-label': 'Mensagem' });
  sendBtn = h('button', { class: 'btn primary', title: 'Enviar (Enter)', onclick: () => (busy ? cancel() : void send()) }, icon('send'), 'Enviar');
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!busy) void send();
    }
  });
  inputEl.addEventListener('input', () => {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, 220)}px`;
  });
  root.append(
    h('aside', { class: 'side' },
      h('div', { class: 'side-head' }, h('span', {}, 'Conversas'), h('button', { class: 'icon-btn', title: 'Nova conversa', onclick: () => void newConversation() }, icon('plus'))),
      listEl,
    ),
    h('div', { class: 'chat-col' },
      msgsEl,
      h('div', { class: 'composer' }, h('div', { class: 'composer-inner' },
        chipsEl,
        h('div', { class: 'composer-row' }, inputEl, sendBtn),
        h('div', { class: 'hint' },
          h('span', {}, 'Enter envia · Shift+Enter nova linha'),
          h('span', {}, 'Use ', h('b', {}, '+ contexto'), ' no explorador para escolher arquivos que a IA deve ler'),
        ),
      )),
    ),
  );
  renderChips();
  void reloadConversations();
}

export async function onProjectChanged(): Promise<void> {
  activeConv = null;
  live = null;
  state.contextPaths.clear();
  render();
}

export async function reloadConversations(): Promise<void> {
  if (!state.project) return;
  convs = await api<Conversation[]>('conv:list');
  if (activeConv === null && convs.length) activeConv = convs[0].id;
  renderList();
  await renderMessages();
}

function renderList(): void {
  listEl.replaceChildren();
  if (!convs.length) listEl.append(h('div', { class: 'empty' }, 'Nenhuma conversa neste projeto ainda.'));
  for (const c of convs) {
    listEl.append(
      h('div', { class: `conv ${c.id === activeConv ? 'active' : ''}`, title: `Atualizada em ${fmtTime(c.updated_at)}`, onclick: () => void selectConv(c.id) },
        h('span', { class: 't' }, c.title),
        h('button', { class: 'icon-btn', title: 'Excluir conversa', onclick: async (e: Event) => {
          e.stopPropagation();
          if (!(await confirmDialog('Excluir conversa', `Excluir "${c.title}" e todas as suas mensagens?`, 'Excluir', true))) return;
          await api('conv:delete', c.id);
          if (activeConv === c.id) activeConv = null;
          await reloadConversations();
        } }, icon('trash')),
      ),
    );
  }
}

async function selectConv(id: number): Promise<void> {
  if (busy) return toast('Aguarde a resposta atual terminar ou cancele-a.');
  activeConv = id;
  renderList();
  await renderMessages();
}

async function newConversation(): Promise<number> {
  const id = await api<number>('conv:create');
  activeConv = id;
  convs = await api<Conversation[]>('conv:list');
  renderList();
  await renderMessages();
  inputEl.focus();
  return id;
}

async function renderMessages(): Promise<void> {
  msgsEl.replaceChildren();
  if (activeConv === null) {
    msgsEl.append(h('div', { class: 'empty', style: 'margin-top:12vh' }, h('h3', { style: 'color:var(--text)' }, state.project?.name ?? ''), 'Comece descrevendo uma tarefa de programação.'));
    return;
  }
  const rows = await api<MsgRow[]>('conv:messages', activeConv);
  for (const m of rows) msgsEl.append(messageEl(m.role, m.content, m.model));
  scrollDown();
}

function messageEl(role: string, content: string, model?: string | null): HTMLElement {
  const body = h('div', { class: 'body' });
  if (role === 'user') body.textContent = content;
  else body.append(renderMarkdown(content));
  return h('div', { class: `msg ${role}` }, h('div', { class: 'who' }, role === 'user' ? 'Você' : 'Forge AI', model ? h('span', { class: 'mono' }, model) : null), body);
}

const scrollDown = () => requestAnimationFrame(() => { msgsEl.scrollTop = msgsEl.scrollHeight; });

function renderChips(): void {
  if (!chipsEl) return;
  chipsEl.replaceChildren(
    ...[...state.contextPaths].map((p) =>
      h('span', { class: 'chip', title: p }, icon('paperclip'), p.split('/').pop() ?? p,
        h('button', { class: 'icon-btn', 'aria-label': `Remover ${p} do contexto`, onclick: () => { state.contextPaths.delete(p); document.dispatchEvent(new CustomEvent('forge:context-changed')); } }, icon('x'))),
    ),
  );
}

async function send(): Promise<void> {
  const text = inputEl.value.trim();
  if (!text || busy) return;
  const sel = state.settings.selection;
  const prov = state.settings.providers.find((p) => p.id === sel.providerId);
  if (prov && prov.kind !== 'ollama' && prov.kind !== 'openai-compatible' && !prov.hasKey) {
    toast(`Configure a chave de API de "${prov.label}" em Configurações, ou escolha outro modelo.`, 'bad', 6000);
  }
  try {
    const convId = activeConv ?? (await newConversation());
    inputEl.value = '';
    inputEl.style.height = 'auto';
    msgsEl.querySelector('.empty')?.remove();
    msgsEl.append(messageEl('user', text));

    const body = h('div', { class: 'body' });
    const steps = h('div', { class: 'steps' });
    const status = h('div', { class: 'thinking' }, h('i'), h('i'), h('i'), h('span', {}, 'Iniciando…'));
    const wrap = h('div', { class: 'msg assistant' }, h('div', { class: 'who' }, 'Forge AI', h('span', { class: 'mono' }, `${sel.providerId}/${sel.modelId}`)), body, steps, status);
    msgsEl.append(wrap);
    live = { convId, body, steps, status, text: '' };
    setBusy(true);
    scrollDown();
    log(`Pedido enviado a ${sel.providerId}/${sel.modelId} (${state.contextPaths.size} arquivo(s) de contexto)`);
    await api('chat:send', { conversationId: convId, text, contextPaths: [...state.contextPaths] });
  } catch (e) {
    setBusy(false);
    toast((e as Error).message, 'bad', 7000);
  }
}

function cancel(): void {
  if (activeConv !== null) void api('chat:cancel', activeConv);
}

function setBusy(b: boolean): void {
  busy = b;
  state.hooks.setBusy(b);
  sendBtn.replaceChildren(icon(b ? 'stop' : 'send'), b ? 'Cancelar' : 'Enviar');
  sendBtn.classList.toggle('danger', b);
  sendBtn.classList.toggle('primary', !b);
}

function statusText(t: string): void {
  const span = live?.status.querySelector('span');
  if (span) span.textContent = t;
}

interface ChatEvent {
  conversationId: number;
  type: 'status' | 'token' | 'file' | 'command' | 'model';
  text?: string;
  path?: string;
  applied?: boolean;
  command?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  durationMs?: number;
  skipped?: string;
  output?: string;
  problems?: Problem[];
  provider?: string;
  model?: string;
}

function onEvent(e: ChatEvent): void {
  if (!live || e.conversationId !== live.convId) return;
  switch (e.type) {
    case 'status':
      statusText(e.text ?? '');
      log(e.text ?? '');
      break;
    case 'token':
      live.text += e.text ?? '';
      live.body.replaceChildren(renderMarkdown(stripActions(live.text)));
      scrollDown();
      break;
    case 'model':
      state.hooks.updateStatus();
      document.getElementById('st-msg')!.textContent = `Respondendo via ${e.provider} / ${e.model}`;
      break;
    case 'file':
      live.steps.append(stepEl(e.applied ? 'ok' : 'skip', `${e.applied ? 'Arquivo gravado' : 'Arquivo NÃO gravado'}: ${e.path}`, e.applied ? 'abrir' : 'recusado', undefined, e.applied ? () => state.hooks.openFile(e.path!) : undefined));
      log(`${e.applied ? 'Gravado' : 'Recusado'}: ${e.path}`);
      void state.hooks.refreshTree();
      scrollDown();
      break;
    case 'command': {
      if (e.skipped) {
        live.steps.append(stepEl('skip', `$ ${e.command}`, e.skipped));
        log(`Comando não executado (${e.skipped}): ${e.command}`);
      } else {
        const ok = e.exitCode === 0 && !e.timedOut;
        live.steps.append(stepEl(ok ? 'ok' : 'fail', `$ ${e.command}`, e.timedOut ? 'tempo esgotado' : `saída ${e.exitCode} · ${((e.durationMs ?? 0) / 1000).toFixed(1)}s`, e.output));
        log(`Comando ${ok ? 'OK' : 'FALHOU'}: ${e.command}`);
        state.problems = e.problems ?? [];
        document.dispatchEvent(new CustomEvent('forge:problems'));
      }
      scrollDown();
      break;
    }
  }
}

function stepEl(kind: 'ok' | 'fail' | 'skip', title: string, tag: string, output?: string, onClick?: () => void): HTMLElement {
  const el = h('div', { class: `step ${kind} ${output || onClick ? 'clickable' : ''}` });
  const head = h('div', { class: 's-head', onclick: () => { if (onClick) onClick(); else if (output) el.classList.toggle('open'); } }, h('span', { class: 'dot' }), h('span', { class: 'mono' }, title), h('span', { class: 'tag' }, tag));
  el.append(head);
  if (output) el.append(h('pre', {}, output));
  return el;
}

interface DoneEvent { conversationId: number; text?: string; error?: string; cancelled?: boolean; report?: { filesWritten: string[]; verification: string } }

function onDone(e: DoneEvent): void {
  const l = live;
  if (l && e.conversationId === l.convId) {
    l.status.remove();
    if (e.error) {
      l.body.replaceChildren(h('p', { style: 'color:var(--bad)' }, e.cancelled ? 'Cancelado.' : `Erro: ${e.error}`));
      if (!e.cancelled) toast(e.error, 'bad', 8000);
    } else if (e.text) {
      l.body.replaceChildren(renderMarkdown(e.text));
      const v = e.report?.verification;
      document.getElementById('st-msg')!.textContent = v ? `Concluído · status: ${v}` : 'Concluído';
    }
    scrollDown();
  }
  live = null;
  setBusy(false);
  void api<Conversation[]>('conv:list').then((c) => { convs = c; renderList(); });
  void state.hooks.refreshTree();
  if (e.report?.filesWritten.length) document.dispatchEvent(new CustomEvent('forge:files-changed', { detail: e.report.filesWritten }));
}

interface DiffLine { type: 'same' | 'add' | 'del'; text: string }
interface Approval {
  id: string;
  kind: 'write' | 'run';
  path?: string;
  isNew?: boolean;
  diff?: DiffLine[];
  command?: string;
  reason?: string;
}

function onApproval(req: Approval): void {
  const answer = (ok: boolean) => void api('approval:respond', { id: req.id, ok });
  let body: HTMLElement;
  let title: string;
  if (req.kind === 'write') {
    title = req.isNew ? `Criar arquivo: ${req.path}` : `Alterar arquivo: ${req.path}`;
    body = h('div', {},
      h('p', { class: 'note' }, req.isNew ? 'Arquivo novo.' : 'Uma cópia da versão atual será guardada em .forge/backups antes da alteração; você poderá restaurá-la pelo histórico.'),
      h('div', { class: 'diff' }, (req.diff ?? []).map((d) => h('div', { class: d.type === 'same' ? '' : d.type }, `${d.type === 'add' ? '+ ' : d.type === 'del' ? '- ' : '  '}${d.text}`))),
    );
  } else {
    title = 'Executar comando';
    body = h('div', {},
      h('p', {}, 'A IA quer executar este comando na pasta do projeto:'),
      h('pre', { class: 'diff', style: 'padding:10px' }, req.command ?? ''),
      h('p', { class: 'note' }, `Motivo da confirmação: ${req.reason}. A execução tem limite de tempo e não recebe suas chaves de API.`),
    );
  }
  let answered = false;
  modal({
    title,
    body,
    actions: [
      { label: 'Recusar', onClick: () => { answered = true; answer(false); } },
      { label: req.kind === 'write' ? 'Aprovar e gravar' : 'Executar', kind: 'primary', onClick: () => { answered = true; answer(true); } },
    ],
    onClose: () => { if (!answered) answer(false); },
  });
}
