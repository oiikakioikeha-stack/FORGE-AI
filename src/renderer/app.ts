import { $, api, h, icon, toast } from './dom';
import { SettingsPayload, state } from './state';
import * as chat from './chat';
import * as code from './code';
import * as settings from './settings';

type View = 'chat' | 'code' | 'settings';

function showView(v: View): void {
  document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${v}`));
  document.querySelectorAll('.act').forEach((el) => el.classList.toggle('active', (el as HTMLElement).dataset.view === v));
  document.dispatchEvent(new CustomEvent('forge:show-view', { detail: v }));
}

function buildModelSelect(): void {
  const sel = $('#model-select') as HTMLSelectElement;
  const s = state.settings;
  sel.replaceChildren();
  const groups = s.providers.filter((p) => p.enabled && p.models.length);
  if (!groups.length) sel.append(h('option', { value: '' }, 'Nenhum modelo configurado'));
  for (const p of groups) {
    sel.append(h('optgroup', { label: p.label }, p.models.map((m) => h('option', { value: `${p.id}::${m.id}`, selected: p.id === s.selection.providerId && m.id === s.selection.modelId }, m.label || m.id))));
  }
  updateStatus();
}

function updateStatus(): void {
  const s = state.settings;
  const prov = s.providers.find((p) => p.id === s.selection.providerId);
  $('#st-model').replaceChildren('Modelo atual: ', h('b', {}, prov ? `${prov.label} · ${s.selection.modelId}` : 'nenhum'), s.fallbacks.length ? ` (+${s.fallbacks.length} fallback)` : '');
}

function updateProjectButton(): void {
  const btn = $('#project-btn');
  btn.replaceChildren(icon('folder'), ' ', state.project ? state.project.name : 'Abrir projeto…');
  btn.title = state.project ? state.project.root : 'Abrir pasta do projeto';
}

async function pickProject(): Promise<void> {
  try {
    const p = await api<{ root: string; name: string } | null>('project:pick');
    if (p) await setProject(p);
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
}

async function setProject(p: { root: string; name: string }): Promise<void> {
  state.project = p;
  updateProjectButton();
  await chat.onProjectChanged();
  code.onProjectChanged();
  settings.onProjectChanged();
  $('#st-msg').textContent = `Projeto: ${p.root}`;
}

async function boot(): Promise<void> {
  try {
    state.settings = await api<SettingsPayload>('settings:get');
  } catch (e) {
    document.body.textContent = `Falha ao iniciar: ${(e as Error).message}`;
    return;
  }
  // icons
  document.querySelectorAll<HTMLElement>('.act').forEach((b) => b.append(icon(b.dataset.view!)));
  document.querySelectorAll<HTMLElement>('.act').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view as View)));

  state.hooks.updateStatus = updateStatus;
  chat.initChat($('#view-chat'));
  code.initCode($('#view-code'));
  settings.initSettings($('#view-settings'));

  $('#project-btn').addEventListener('click', () => void pickProject());
  document.addEventListener('forge:pick-project', () => void pickProject());
  document.addEventListener('forge:show-view', ((e: CustomEvent<string>) => {
    if (e.detail === 'code') {
      $('#view-chat').classList.remove('active');
      $('#view-settings').classList.remove('active');
      $('#view-code').classList.add('active');
      document.querySelectorAll('.act').forEach((el) => el.classList.toggle('active', (el as HTMLElement).dataset.view === 'code'));
    }
  }) as EventListener);
  document.addEventListener('forge:models-changed', buildModelSelect);
  document.addEventListener('forge:ui-changed', () => code.restartAutosave());
  document.addEventListener('forge:project-data-deleted', () => void chat.reloadConversations());

  ($('#model-select') as HTMLSelectElement).addEventListener('change', async (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (!v) return;
    const [providerId, ...rest] = v.split('::');
    state.settings.selection = { providerId, modelId: rest.join('::') };
    await api('settings:setSelection', state.settings.selection);
    updateStatus();
    settings.render();
  });

  buildModelSelect();
  updateProjectButton();

  if (state.settings.lastProject) {
    try {
      await setProject(await api<{ root: string; name: string }>('project:open', state.settings.lastProject));
    } catch {
      /* the folder may have been moved; the user can open another one */
    }
  }
  $('#st-msg').textContent ||= 'Pronto';
}

void boot();
