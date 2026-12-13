import * as chat from './chat';
import { $, api, h, icon, toast } from './dom';
import { applyStatus, refreshLocal } from './local';
import * as settings from './settings';
import * as setup from './setup';
import { initSidebar } from './sidebar';
import { Conversation, Dot, LocalInfo, LocalStatus, Settings, View, bus, describeLocal, state } from './state';

/** Sem IA instalada (ou instalando agora) não há com quem conversar: a tela de instalação assume. */
function needsSetup(): boolean {
  if (!state.local || state.settings.mode !== 'local') return false;
  return state.local.status.phase === 'installing' || state.local.installed.length === 0;
}

function updateTitle(): void {
  const el = $('#title');
  if (state.view === 'settings') el.textContent = 'Configurações';
  else if (state.view === 'setup') el.textContent = 'Instalação da IA';
  else el.textContent = state.conversations.find((c) => c.id === state.currentId)?.title ?? 'Nova conversa';
}

function updateChip(): void {
  const chip = $('#ai-chip');
  let info: { dot: Dot; text: string; title: string };
  const s = state.settings;
  if (s.mode === 'online') {
    const p = s.providers.find((x) => x.id === s.selection.providerId);
    info = { dot: 'good', text: `Online: ${p?.label ?? s.selection.providerId}`, title: `Modelo ${s.selection.modelId}. O texto das conversas é enviado ao provedor.` };
  } else {
    info = describeLocal(state.local.status);
  }
  chip.className = 'status-chip';
  chip.title = info.title;
  chip.replaceChildren(h('span', { class: `dot ${info.dot}`, 'aria-hidden': 'true' }), info.text);
}

/** Aviso fixo quando a IA está instalada mas não conseguiu iniciar. */
function updateBanner(): void {
  const box = $('#banner');
  const st = state.local.status;
  const visible = state.settings.mode === 'local' && st.phase === 'error' && state.local.installed.length > 0;
  box.hidden = !visible;
  if (!visible) {
    box.replaceChildren();
    return;
  }
  box.replaceChildren(
    h('div', { class: 'notice bad', role: 'alert' }, icon('alert'),
      h('div', { class: 'grow' }, h('b', {}, 'A IA não conseguiu iniciar'), h('p', {}, st.detail ?? 'Veja as opções nas configurações.')),
      h('button', { class: 'btn small primary', type: 'button', onclick: () => void api('local:start').catch((e: Error) => toast(e.message, 'bad', 8000)) }, icon('refresh'), 'Tentar de novo'),
      h('button', { class: 'btn small', type: 'button', onclick: () => show('settings') }, 'Ver detalhes e opções')),
  );
}

function show(v: View): void {
  state.view = v;
  document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${v}`));
  $('#open-settings').classList.toggle('active', v === 'settings');
  updateTitle();
  bus.emit('view-changed');
  if (v === 'setup') setup.openSetup();
  else if (v === 'settings') void settings.openSettings();
  else chat.focusInput();
}

/** `force`: leva o usuário à instalação mesmo que ele esteja no chat (no início e quando uma instalação começa). */
function route(force = false): void {
  const need = needsSetup();
  if (need && state.view === 'chat' && force) show('setup');
  else if (!need && state.view === 'setup') show('chat');
  updateChip();
  updateBanner();
  updateTitle();
}

function fatal(e: unknown): void {
  $('#main').replaceChildren(h('div', { class: 'fatal' }, h('h2', {}, 'Não consegui abrir o Forge AI'), h('p', {}, (e as Error).message), h('p', { class: 'note' }, 'Feche o app e abra de novo. Se o problema continuar, apague a pasta de dados nas configurações do Windows e tente outra vez.')));
}

async function boot(): Promise<void> {
  try {
    const [s, l, c] = await Promise.all([api<Settings>('settings:get'), api<LocalInfo>('local:info'), api<Conversation[]>('conv:list')]);
    state.settings = s;
    state.local = l;
    state.conversations = c;
  } catch (e) {
    fatal(e);
    return;
  }

  $('#new-chat').replaceChildren(icon('plus'), 'Nova conversa');
  $('#open-settings').replaceChildren(icon('settings'), 'Configurações');
  initSidebar($('#conv-list'));
  chat.initChat($('#view-chat'));
  setup.initSetup($('#view-setup'));
  settings.initSettings($('#view-settings'));

  $('#new-chat').addEventListener('click', () => bus.emit('open-conversation', null));
  $('#open-settings').addEventListener('click', () => show(state.view === 'settings' ? 'chat' : 'settings'));
  $('#ai-chip').addEventListener('click', () => {
    if (state.settings.mode === 'local' && (needsSetup() || state.local.status.phase === 'installing')) show('setup');
    else show('settings');
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      bus.emit('open-conversation', null);
    }
  });

  bus.on('open-conversation', (id: number | null) => {
    if (state.view !== 'chat') show('chat');
    void chat.openConversation(id);
  });
  bus.on('open-view', (v: View) => show(v));
  bus.on('conversation-changed', updateTitle);
  bus.on('conversations-changed', updateTitle);
  bus.on('providers-changed', updateChip);
  bus.on('mode-changed', () => route(true));
  bus.on('local-changed', () => route(false));
  bus.on('local-status', (s: LocalStatus) => {
    // Quando uma instalação começa (inclusive a partir das configurações), mostra o progresso.
    if (s.phase === 'installing' && state.view === 'chat') show('setup');
    updateChip();
    updateBanner();
  });
  bus.on('need-setup', () => {
    void refreshLocal()
      .catch(() => undefined)
      .then(() => {
        if (needsSetup()) show('setup');
      });
  });

  window.forge.listen('local:status', (s: LocalStatus) => {
    // Só quando a fase muda vale rebuscar a lista de modelos; o resto (progresso) chega a cada instante.
    if (applyStatus(s)) void refreshLocal().catch(() => undefined);
  });
  window.addEventListener('unhandledrejection', (e) => {
    e.preventDefault();
    toast(e.reason instanceof Error ? e.reason.message : String(e.reason), 'bad', 7000);
  });

  await chat.openConversation(null);
  show('chat');
  route(true);
}

void boot();
