import { OutputFile, extractFiles, mergeContinuation, parseMessage } from '../core/blocks';
import { api, copyText, h, icon, toast } from './dom';
import { renderMessageBody, renderSegments } from './render';
import { Msg, bus, state } from './state';

/** Resposta que está sendo escrita agora (só uma por vez em todo o app). */
interface Live {
  conversationId: number;
  isContinue: boolean;
  /** Em "Continuar": o que já existia da resposta. */
  base: string;
  text: string;
  status: string;
  raf: number | null;
  el: HTMLElement | null;
  body: HTMLElement | null;
  dots: HTMLElement | null;
  statusText: HTMLElement | null;
}
interface ChatErr { conversationId: number; text: string; needsSetup: boolean }
interface DoneEvent { conversationId: number; messageId?: number; text?: string; finish?: string; model?: string; cancelled?: boolean; error?: string; needsSetup?: boolean }
interface ChatEvent { conversationId: number; type: 'token' | 'status'; text: string }

const STARTERS: { tag: string; title: string; prompt: string }[] = [
  { tag: 'Python', title: 'Jogo da cobrinha', prompt: 'Crie um jogo da cobrinha (snake) em Python com pygame, com pontuação, recorde salvo em arquivo e tela de game over. Quero o código completo e como rodar.' },
  { tag: 'Java', title: 'Mod de Minecraft com Fabric', prompt: 'Crie um mod de Minecraft Java Edition com Fabric que adiciona uma espada de rubi (com dano maior que a de diamante) e o minério de rubi. Mostre todos os arquivos necessários (build.gradle, fabric.mod.json, classes e recursos) e diga para qual versão do jogo o código foi escrito.' },
  { tag: 'Node.js', title: 'API de tarefas', prompt: 'Crie uma API REST em Node.js com Express para uma lista de tarefas (criar, listar, editar e apagar), com validação dos dados, armazenamento em arquivo JSON e instruções para rodar.' },
  { tag: 'C#', title: 'Personagem no Unity', prompt: 'Escreva um script em C# para Unity de controle de personagem em terceira pessoa, com andar, correr, pular e câmera que segue o jogador.' },
  { tag: 'Luau', title: 'Loja para Roblox', prompt: 'Crie um sistema de loja para Roblox em Luau, com script de servidor e de cliente, interface simples e validação no servidor contra exploits.' },
  { tag: 'HTML', title: 'Página para loja online', prompt: 'Crie uma página moderna e responsiva em HTML, CSS e JavaScript para uma loja online, com vitrine de produtos, carrinho simples e botão de WhatsApp.' },
];

let live: Live | null = null;
let lastError: ChatErr | null = null;
let messages: Msg[] = [];
let loadToken = 0;
let stick = true;

let scroller: HTMLElement;
let thread: HTMLElement;
let empty: HTMLElement;
let input: HTMLTextAreaElement;
let sendBtn: HTMLButtonElement;
let liveHint: HTMLElement;
let toBottom: HTMLButtonElement;

// ---- ajudas ----------------------------------------------------------------------------------
const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
function scrollToBottom(force = false): void {
  if (force || stick) scroller.scrollTop = scroller.scrollHeight;
}
function autosize(): void {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
}
const avatar = (forging = false): HTMLElement => h('div', { class: `avatar${forging ? ' forging' : ''}`, 'aria-hidden': 'true' }, h('span', { class: 'brand-mark' }));

/** True se a IA está escrevendo (em qualquer conversa, ou numa conversa específica). */
export function isGenerating(conversationId?: number): boolean {
  return live !== null && (conversationId === undefined || live.conversationId === conversationId);
}
export function focusInput(): void {
  input?.focus();
}

// ---- construção da tela -----------------------------------------------------------------------
export function initChat(container: HTMLElement): void {
  empty = h('div', { class: 'empty' },
    h('h2', {}, 'O que vamos construir?'),
    h('p', { class: 'lede' }, 'Conte em português o que você quer: um jogo, um mod, um site, uma API, um script. A IA escreve os arquivos completos e você copia ou salva.'),
    h('ul', { class: 'starters' }, STARTERS.map((s) => h('li', {}, h('button', { class: 'starter', type: 'button', title: s.prompt, onclick: () => useStarter(s.prompt) }, h('span', { class: 'tag' }, s.tag), h('span', { class: 'ttl' }, s.title))))),
    h('p', { class: 'fine' }, 'Funciona em qualquer linguagem. Os exemplos só preenchem a caixa de mensagem, e você pode editar antes de enviar.'));
  thread = h('div', { class: 'thread' });
  scroller = h('div', { class: 'scroller' }, empty, thread);
  scroller.addEventListener('scroll', () => {
    stick = nearBottom();
    toBottom.hidden = stick || !hasContent();
  }, { passive: true });

  toBottom = h('button', { class: 'to-bottom', type: 'button', title: 'Ir para o fim da conversa', 'aria-label': 'Ir para o fim da conversa', onclick: () => { stick = true; scrollToBottom(true); toBottom.hidden = true; } }, icon('chevron'));
  toBottom.hidden = true;

  input = h('textarea', { class: 'composer-input', rows: '1', 'aria-label': 'Mensagem para a IA', spellcheck: 'true' });
  sendBtn = h('button', { class: 'send', type: 'button' }, icon('send'));
  liveHint = h('span', { class: 'live-hint' });
  const composer = h('div', { class: 'composer' },
    h('div', { class: 'composer-box' }, input, sendBtn),
    h('div', { class: 'composer-hint' }, h('span', {}, 'Enter envia'), h('span', {}, 'Shift+Enter quebra a linha'), liveHint, h('span', { class: 'grow' }), h('span', { class: 'caution' }, 'A IA pode errar: teste o código antes de usar.')));

  input.addEventListener('input', () => { autosize(); updateComposer(); });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (live) toast('Aguarde a resposta terminar ou clique em Parar.');
    else void send(input.value);
  });
  sendBtn.addEventListener('click', () => (live ? void stop() : void send(input.value)));

  container.replaceChildren(scroller, toBottom, composer);
  updateComposer();

  window.forge.listen('chat:event', (ev: ChatEvent) => onEvent(ev));
  window.forge.listen('chat:done', (d: DoneEvent) => void onDone(d));
}

function hasContent(): boolean {
  return messages.length > 0 || live !== null;
}

function useStarter(prompt: string): void {
  input.value = prompt;
  autosize();
  updateComposer();
  input.focus();
  input.setSelectionRange(prompt.length, prompt.length);
}

function updateComposer(): void {
  const busy = live !== null;
  sendBtn.replaceChildren(icon(busy ? 'stop' : 'send'));
  sendBtn.classList.toggle('stop', busy);
  sendBtn.disabled = !busy && input.value.trim() === '';
  const label = busy ? 'Parar a resposta' : 'Enviar mensagem';
  sendBtn.title = label;
  sendBtn.setAttribute('aria-label', label);
  input.placeholder = busy ? 'A IA está escrevendo. Você já pode ir preparando a próxima mensagem…' : 'Descreva o que você quer criar (jogo, mod, site, API, script…)';
  liveHint.textContent = busy && live!.conversationId !== state.currentId ? 'A IA está respondendo em outra conversa.' : '';
}

// ---- conversas --------------------------------------------------------------------------------
export async function refreshConversations(): Promise<void> {
  state.conversations = await api<typeof state.conversations>('conv:list');
  bus.emit('conversations-changed');
}

async function reloadMessages(): Promise<void> {
  const id = state.currentId;
  const token = ++loadToken;
  const rows = id === null ? [] : await api<Msg[]>('conv:messages', id);
  if (token === loadToken) messages = rows;
}

/** Abre uma conversa existente, ou a tela de "nova conversa" (id nulo). */
export async function openConversation(id: number | null): Promise<void> {
  state.currentId = id;
  lastError = lastError && lastError.conversationId === id ? lastError : null;
  try {
    await reloadMessages();
  } catch (e) {
    messages = [];
    toast((e as Error).message, 'bad');
  }
  stick = true;
  renderThread();
  scrollToBottom(true);
  updateComposer();
  bus.emit('conversation-changed');
  if (id === null) input.focus();
}

function renderThread(): void {
  const cur = state.currentId;
  const liveHere = live !== null && live.conversationId === cur;
  // Ao continuar, a última resposta é mostrada pelo elemento "vivo" (texto antigo + novo).
  const shown = liveHere && live!.isContinue ? messages.slice(0, -1) : messages;
  const prevTop = scroller.scrollTop;
  const frag = document.createDocumentFragment();
  shown.forEach((m, i) => {
    if (m.role === 'user') frag.append(userEl(m));
    else if (m.role === 'assistant') frag.append(assistantEl(m, i === shown.length - 1 && live === null));
  });
  if (liveHere) frag.append(liveEl());
  if (lastError && lastError.conversationId === cur) frag.append(errorEl(lastError));
  thread.replaceChildren(frag);
  const isEmpty = shown.length === 0 && !liveHere && !(lastError && lastError.conversationId === cur);
  empty.hidden = !isEmpty;
  thread.hidden = isEmpty;
  scroller.classList.toggle('is-empty', isEmpty);
  if (!stick) scroller.scrollTop = prevTop;
  toBottom.hidden = stick || isEmpty;
}

function userEl(m: Msg): HTMLElement {
  return h('div', { class: 'msg user', dataset: { id: String(m.id) } }, h('div', { class: 'bubble' }, m.content));
}

function assistantEl(m: Msg, last: boolean): HTMLElement {
  const body = h('div', { class: 'body' });
  const segs = renderMessageBody(body, m.content, true);
  const files = extractFiles(segs);
  const foot = h('div', { class: 'msg-foot' });
  if (m.model) foot.append(h('span', { class: 'meta' }, m.model));
  foot.append(h('span', { class: 'grow' }));
  if (files.length >= 2) {
    foot.append(h('button', { class: 'btn small ghost', type: 'button', title: 'Salvar todos os arquivos desta resposta num único .zip', onclick: () => void saveZip(files) }, icon('download'), `Salvar tudo (${files.length} arquivos, .zip)`));
  }
  foot.append(h('button', { class: 'btn small ghost', type: 'button', title: 'Copiar a resposta inteira', onclick: () => {
    void copyText(m.content).then(() => toast('Resposta copiada.', 'good', 1600), () => toast('Não consegui copiar.', 'bad'));
  } }, icon('copy'), 'Copiar resposta'));
  const content = h('div', { class: 'content' }, body, foot);
  if (last && (m.finish === 'length' || m.finish === 'cancelled')) content.append(continueBanner(m.finish));
  return h('div', { class: 'msg assistant', dataset: { id: String(m.id) } }, avatar(), content);
}

function continueBanner(finish: string): HTMLElement {
  const text = finish === 'length' ? 'A resposta foi cortada porque chegou ao limite de tamanho da IA.' : 'A resposta foi interrompida antes do fim.';
  return h('div', { class: 'notice warn', role: 'status' }, icon('alert'), h('div', { class: 'grow' }, text), h('button', { class: 'btn small primary', type: 'button', onclick: () => void continueReply() }, icon('play'), 'Continuar de onde parou'));
}

function errorEl(e: ChatErr): HTMLElement {
  const last = messages[messages.length - 1];
  const canRetry = !e.needsSetup && !!last && last.role === 'user';
  return h('div', { class: 'msg notice-row' },
    h('div', { class: 'notice bad', role: 'alert' }, icon('alert'),
      h('div', { class: 'grow' }, h('b', {}, 'Não consegui responder'), h('p', {}, e.text)),
      e.needsSetup ? h('button', { class: 'btn small primary', type: 'button', onclick: () => bus.emit('open-view', 'setup') }, 'Abrir a instalação da IA') : null,
      canRetry ? h('button', { class: 'btn small primary', type: 'button', onclick: () => void retry() }, icon('refresh'), 'Tentar de novo') : null));
}

async function saveZip(files: OutputFile[]): Promise<void> {
  try {
    const p = await api<string | null>('file:saveZip', { name: 'projeto.zip', files: files.map((f) => ({ name: f.name, content: f.content })) });
    if (p) toast(`ZIP salvo em ${p}`, 'good', 6000);
  } catch (e) {
    toast((e as Error).message, 'bad', 7000);
  }
}

// ---- resposta ao vivo --------------------------------------------------------------------------
function newLive(conversationId: number, isContinue: boolean, base: string): Live {
  return { conversationId, isContinue, base, text: '', status: '', raf: null, el: null, body: null, dots: null, statusText: null };
}

function liveEl(): HTMLElement {
  const l = live!;
  l.body = h('div', { class: 'body' });
  l.dots = h('span', { class: 'thinking', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
  l.statusText = h('span', { class: 'status-text' });
  l.el = h('div', { class: 'msg assistant live' }, avatar(true), h('div', { class: 'content' }, l.body, h('div', { class: 'live-status', role: 'status', 'aria-live': 'polite' }, l.dots, l.statusText)));
  paintLive();
  return l.el;
}

function schedulePaint(): void {
  if (live && live.raf === null) live.raf = requestAnimationFrame(paintLive);
}

function paintLive(): void {
  const l = live;
  if (!l || !l.body || !l.dots || !l.statusText) return;
  l.raf = null;
  const full = l.isContinue ? mergeContinuation(l.base, l.text) : l.text;
  if (full) renderSegments(l.body, parseMessage(full), false);
  l.dots.hidden = l.text !== '';
  if (l.statusText.textContent !== l.status) l.statusText.textContent = l.status;
  scrollToBottom();
}

function onEvent(ev: ChatEvent): void {
  if (!live || ev.conversationId !== live.conversationId) return;
  if (ev.type === 'token') {
    live.text += ev.text;
    // Avisos de "carregando/escrevendo" somem quando o texto começa; os outros (conversa longa, troca de provedor) ficam.
    if (live.status === 'Escrevendo…' || live.status.startsWith('Carregando')) live.status = '';
  } else {
    live.status = ev.text;
  }
  schedulePaint();
}

async function onDone(d: DoneEvent): Promise<void> {
  if (live && live.conversationId === d.conversationId) {
    if (live.raf !== null) cancelAnimationFrame(live.raf);
    live = null;
  }
  if (d.error) lastError = { conversationId: d.conversationId, text: d.error, needsSetup: !!d.needsSetup };
  updateComposer();
  try {
    await refreshConversations();
    if (state.currentId === d.conversationId) {
      await reloadMessages();
      renderThread();
      scrollToBottom();
    }
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
  updateComposer();
  if (d.cancelled && !d.text) toast('Resposta cancelada.');
  if (d.needsSetup) bus.emit('need-setup');
}

/** Falha ao iniciar o pedido: desfaz o que foi mostrado antes de a IA começar. */
async function abortStart(e: unknown, restoreText?: string): Promise<void> {
  live = null;
  toast((e as Error).message, 'bad', 7000);
  if (restoreText !== undefined && input.value === '') {
    input.value = restoreText;
    autosize();
  }
  try {
    await reloadMessages();
  } catch {
    /* mantém o que está na tela */
  }
  renderThread();
  updateComposer();
}

async function send(raw: string): Promise<void> {
  const text = raw.trim();
  if (!text || live) return;
  let id = state.currentId;
  try {
    if (id === null) {
      id = await api<number>('conv:create');
      state.currentId = id;
      messages = [];
    }
    lastError = null;
    const now = Date.now();
    // A mensagem aparece na hora; o banco guarda a versão definitiva.
    messages = [...messages, { id: -now, role: 'user', content: text, model: null, created_at: now, finish: null }];
    live = newLive(id, false, '');
    input.value = '';
    autosize();
    stick = true;
    renderThread();
    scrollToBottom(true);
    updateComposer();
    bus.emit('conversation-changed');
    await api('chat:send', { conversationId: id, text, mode: 'new' });
    void refreshConversations().catch(() => undefined);
  } catch (e) {
    await abortStart(e, text);
  }
}

async function continueReply(): Promise<void> {
  const id = state.currentId;
  const last = messages[messages.length - 1];
  if (live || id === null || !last || last.role !== 'assistant') return;
  try {
    lastError = null;
    live = newLive(id, true, last.content);
    stick = true;
    renderThread();
    scrollToBottom(true);
    updateComposer();
    await api('chat:send', { conversationId: id, mode: 'continue' });
  } catch (e) {
    await abortStart(e);
  }
}

async function retry(): Promise<void> {
  const id = state.currentId;
  if (live || id === null) return;
  try {
    lastError = null;
    live = newLive(id, false, '');
    stick = true;
    renderThread();
    scrollToBottom(true);
    updateComposer();
    await api('chat:retry', id);
  } catch (e) {
    await abortStart(e);
  }
}

async function stop(): Promise<void> {
  const l = live;
  if (!l) return;
  sendBtn.disabled = true;
  try {
    await api('chat:cancel', l.conversationId);
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
  // Se o aviso de término não chegar (não deveria acontecer), libera a tela mesmo assim.
  setTimeout(() => {
    if (live === l) void onDone({ conversationId: l.conversationId, cancelled: true });
  }, 10_000);
}
