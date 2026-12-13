import { isGenerating } from './chat';
import { api, confirmDialog, h, icon, toast } from './dom';
import { Conversation, bus, state } from './state';

const DAY = 86_400_000;
const GROUPS = ['Hoje', 'Ontem', 'Últimos 7 dias', 'Mais antigas'] as const;

function groupOf(ts: number, startOfToday: number): (typeof GROUPS)[number] {
  if (ts >= startOfToday) return 'Hoje';
  if (ts >= startOfToday - DAY) return 'Ontem';
  if (ts >= startOfToday - 6 * DAY) return 'Últimos 7 dias';
  return 'Mais antigas';
}

let root: HTMLElement;

export function initSidebar(container: HTMLElement): void {
  root = container;
  bus.on('conversations-changed', render);
  bus.on('conversation-changed', render);
  bus.on('view-changed', render);
  render();
}

async function remove(c: Conversation): Promise<void> {
  if (isGenerating(c.id)) {
    toast('Pare a resposta desta conversa antes de apagá-la.');
    return;
  }
  if (!(await confirmDialog('Apagar conversa', `Apagar "${c.title}"? Isso não pode ser desfeito.`, 'Apagar', true))) return;
  try {
    await api('conv:delete', c.id);
  } catch (e) {
    toast((e as Error).message, 'bad');
    return;
  }
  state.conversations = state.conversations.filter((x) => x.id !== c.id);
  if (state.currentId === c.id) bus.emit('open-conversation', null);
  else render();
}

export function render(): void {
  if (!root) return;
  if (state.conversations.length === 0) {
    root.replaceChildren(h('p', { class: 'conv-empty' }, 'Suas conversas ficam guardadas aqui, só neste computador.'));
    return;
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = today.getTime();
  const sorted = [...state.conversations].sort((a, b) => b.updated_at - a.updated_at);
  const out: HTMLElement[] = [];
  for (const g of GROUPS) {
    const list = sorted.filter((c) => groupOf(c.updated_at, start) === g);
    if (!list.length) continue;
    out.push(h('div', { class: 'conv-group' }, g));
    for (const c of list) {
      const active = c.id === state.currentId && state.view === 'chat';
      out.push(
        h('div', { class: `conv${active ? ' active' : ''}` },
          h('button', { class: 'conv-open', type: 'button', title: c.title, 'aria-current': active ? 'true' : undefined, onclick: () => bus.emit('open-conversation', c.id) },
            isGenerating(c.id) ? h('span', { class: 'conv-live', title: 'A IA está respondendo' }) : null,
            h('span', { class: 'conv-title' }, c.title)),
          h('button', { class: 'icon-btn conv-del', type: 'button', title: 'Apagar conversa', 'aria-label': `Apagar a conversa ${c.title}`, onclick: () => void remove(c) }, icon('trash'))),
      );
    }
  }
  root.replaceChildren(...out);
}
