import { api, confirmDialog, fmtTime, h, icon, toast } from './dom';
import { AgentSettings, ProviderCfg, Selection, UiSettings, state } from './state';

let root: HTMLElement;
let notesBox: HTMLElement | null = null;

export function initSettings(container: HTMLElement): void {
  root = container;
  render();
  document.addEventListener('forge:show-view', ((e: CustomEvent<string>) => { if (e.detail === 'settings') void refreshNotes(); }) as EventListener);
}

export function onProjectChanged(): void {
  void refreshNotes();
}

const changed = () => document.dispatchEvent(new CustomEvent('forge:models-changed'));

async function saveProviders(): Promise<void> {
  try {
    await api('settings:setProviders', state.settings.providers.map(({ hasKey: _h, ...p }) => p));
    changed();
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
}

function sw(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = h('input', { type: 'checkbox', checked });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'switch' }, input, label);
}

function num(value: number, min: number, max: number, onChange: (v: number) => void, step = 1): HTMLInputElement {
  const i = h('input', { type: 'number', value: String(value), min: String(min), max: String(max), step: String(step) });
  i.addEventListener('change', () => {
    const v = Math.max(min, Math.min(max, Number(i.value) || min));
    i.value = String(v);
    onChange(v);
  });
  return i;
}

export function render(): void {
  if (!state.settings) return;
  const s = state.settings;
  const inner = h('div', { class: 'settings-inner' });
  inner.append(h('h2', {}, 'Configurações'), h('div', { class: 'muted' }, 'Tudo é salvo automaticamente neste computador.'));

  // ---- providers
  inner.append(h('h3', {}, 'Provedores de IA'));
  if (!s.vaultAvailable) {
    inner.append(h('div', { class: 'warnbox' }, 'A criptografia do Windows não está disponível: por segurança, chaves de API não podem ser salvas. Modelos locais (Ollama) continuam funcionando.'));
  }
  for (const p of s.providers) inner.append(providerCard(p));
  inner.append(h('button', { class: 'btn', onclick: () => {
    const id = `custom-${Date.now().toString(36)}`;
    s.providers.push({ id, kind: 'openai-compatible', label: 'Novo provedor (API compatível com OpenAI)', baseUrl: 'http://127.0.0.1:1234/v1', models: [], enabled: true });
    void saveProviders();
    render();
  } }, icon('plus'), 'Adicionar provedor compatível com OpenAI'));

  // ---- selection / fallback
  inner.append(h('h3', {}, 'Modelo em uso e fallback'));
  const options = allModels();
  const primary = h('select', { 'aria-label': 'Modelo principal' }, options.map((o) => h('option', { value: o.value, selected: o.value === `${s.selection.providerId}::${s.selection.modelId}` }, o.label)));
  primary.addEventListener('change', () => {
    const [providerId, ...rest] = primary.value.split('::');
    s.selection = { providerId, modelId: rest.join('::') };
    void api('settings:setSelection', s.selection);
    changed();
  });
  const fbList = h('div', {});
  const renderFb = () => {
    fbList.replaceChildren(
      ...(s.fallbacks.length ? [] : [h('div', { class: 'note' }, 'Sem fallback: se o modelo principal falhar, o erro é mostrado.')]),
      ...s.fallbacks.map((f, i) => h('div', { class: 'row' },
        h('span', { class: 'badge' }, `${i + 1}º`),
        h('span', { class: 'mono' }, `${f.providerId} / ${f.modelId}`),
        h('button', { class: 'btn small', disabled: i === 0, onclick: () => { [s.fallbacks[i - 1], s.fallbacks[i]] = [s.fallbacks[i], s.fallbacks[i - 1]]; void api('settings:setFallbacks', s.fallbacks); renderFb(); } }, '↑'),
        h('button', { class: 'btn small', disabled: i === s.fallbacks.length - 1, onclick: () => { [s.fallbacks[i + 1], s.fallbacks[i]] = [s.fallbacks[i], s.fallbacks[i + 1]]; void api('settings:setFallbacks', s.fallbacks); renderFb(); } }, '↓'),
        h('button', { class: 'btn small danger', onclick: () => { s.fallbacks.splice(i, 1); void api('settings:setFallbacks', s.fallbacks); renderFb(); } }, 'Remover'))),
    );
  };
  renderFb();
  const addFb = h('select', { 'aria-label': 'Adicionar fallback' }, h('option', { value: '' }, '+ adicionar modelo de fallback…'), options.map((o) => h('option', { value: o.value }, o.label)));
  addFb.addEventListener('change', () => {
    if (!addFb.value) return;
    const [providerId, ...rest] = addFb.value.split('::');
    s.fallbacks.push({ providerId, modelId: rest.join('::') });
    void api('settings:setFallbacks', s.fallbacks);
    addFb.value = '';
    renderFb();
  });
  inner.append(h('div', { class: 'card' },
    h('div', { class: 'grid2' }, h('span', {}, 'Modelo principal'), primary),
    h('div', { style: 'margin-top:12px' }, h('div', { class: 'note' }, 'Ordem de fallback quando o provedor está indisponível, sem chave válida ou com cota esgotada. O aplicativo não impõe limite próprio de mensagens: valem os limites e cotas de cada provedor.'), fbList, addFb)));

  // ---- agent
  inner.append(h('h3', {}, 'Execução e revisão automática'));
  const a = s.agent;
  const saveAgent = (patch: Partial<AgentSettings>) => { Object.assign(a, patch); void api('settings:setAgent', patch); };
  inner.append(h('div', { class: 'card' },
    h('div', { class: 'grid2' },
      h('span', {}, 'Rodadas de revisão (máx.)'), h('div', { class: 'row' }, num(a.maxReviewRounds, 0, 20, (v) => saveAgent({ maxReviewRounds: v })), h('span', { class: 'note' }, 'Limite de ciclos "corrigir e verificar de novo". 0 desativa.')),
      h('span', {}, 'Tempo máx. por comando'), h('div', { class: 'row' }, num(Math.round(a.commandTimeoutMs / 1000), 5, 1800, (v) => saveAgent({ commandTimeoutMs: v * 1000 })), h('span', { class: 'note' }, 'segundos')),
    ),
    h('div', { style: 'display:flex;flex-direction:column;gap:8px;margin-top:12px' },
      sw('Pedir à IA uma autocrítica do código gerado antes de concluir', a.selfReview, (v) => saveAgent({ selfReview: v })),
      sw('Executar sem perguntar apenas testes/compilações conhecidos (npm test, pytest, dotnet build…)', a.autoRunSafeCommands, (v) => saveAgent({ autoRunSafeCommands: v })),
      sw('Gravar arquivos sem pedir aprovação (sempre é feito backup antes)', a.autoApplyWrites, (v) => saveAgent({ autoApplyWrites: v })),
    ),
    h('p', { class: 'note' }, 'Qualquer outro comando, instalação de pacotes ou comando encadeado exige sua aprovação. Comandos destrutivos (rm -rf, del /s, format, registro, desligar…) são sempre bloqueados.')));

  // ---- ui
  inner.append(h('h3', {}, 'Interface do editor'));
  const ui = s.ui;
  const saveUi = (patch: Partial<UiSettings>) => { Object.assign(ui, patch); void api('settings:setUi', ui); document.dispatchEvent(new CustomEvent('forge:ui-changed')); };
  inner.append(h('div', { class: 'card' },
    h('div', { class: 'grid2' },
      h('span', {}, 'Salvamento automático'), h('div', { class: 'row' }, sw('Ativado', ui.autosave, (v) => saveUi({ autosave: v })), num(ui.autosaveSeconds, 1, 120, (v) => saveUi({ autosaveSeconds: v })), h('span', { class: 'note' }, 'segundos')),
      h('span', {}, 'Tamanho da fonte'), h('div', { class: 'row' }, num(ui.fontSize, 10, 24, (v) => saveUi({ fontSize: v })), h('span', { class: 'note' }, 'vale para novas abas abertas')),
    )));

  // ---- memory & data
  inner.append(h('h3', {}, 'Memória e dados'));
  notesBox = h('div', {});
  inner.append(h('div', { class: 'card' },
    h('b', {}, 'Base de conhecimento do projeto atual'),
    h('p', { class: 'note' }, 'Fatos e preferências que a IA deve lembrar neste projeto (ex.: "usamos FastAPI e PostgreSQL", "prefiro tipagem estrita"). Cada projeto tem a sua; nunca são misturados.'),
    notesBox,
  ));
  inner.append(h('div', { class: 'card' },
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: async () => { try { const f = await api<string | null>('data:export'); if (f) toast(`Exportado para ${f}`, 'good'); } catch (e) { toast((e as Error).message, 'bad'); } } }, 'Exportar meus dados (JSON)'),
      h('button', { class: 'btn', onclick: () => void api('app:openDataDir') }, 'Abrir pasta de dados'),
      h('button', { class: 'btn danger', onclick: async () => {
        if (!state.project) return toast('Abra um projeto primeiro.');
        if (!(await confirmDialog('Apagar dados do projeto', `Apagar todas as conversas e notas de "${state.project.name}"? Os arquivos do projeto não são tocados.`, 'Apagar', true))) return;
        await api('data:deleteProject');
        document.dispatchEvent(new CustomEvent('forge:project-data-deleted'));
        await refreshNotes();
        toast('Dados do projeto apagados.', 'good');
      } }, 'Apagar dados deste projeto'),
      h('button', { class: 'btn danger', onclick: async () => {
        if (!(await confirmDialog('Apagar TUDO', 'Apagar todas as conversas, notas e chaves de API salvas, de todos os projetos? Isso não pode ser desfeito.', 'Apagar tudo', true))) return;
        await api('data:deleteAll');
        const fresh = await api<typeof state.settings>('settings:get');
        Object.assign(state.settings, fresh);
        document.dispatchEvent(new CustomEvent('forge:project-data-deleted'));
        changed();
        render();
        toast('Todos os dados foram apagados.', 'good');
      } }, 'Apagar todos os dados'),
    )));
  root.replaceChildren(h('div', { class: 'settings' }, inner));
  void refreshNotes();
}

function allModels(): { value: string; label: string }[] {
  return state.settings.providers.filter((p) => p.enabled).flatMap((p) => p.models.map((m) => ({ value: `${p.id}::${m.id}`, label: `${p.label} — ${m.label || m.id}` })));
}

function providerCard(p: ProviderCfg): HTMLElement {
  const s = state.settings;
  const keyInput = h('input', { type: 'password', placeholder: p.hasKey ? '•••••••• (salva — digite para substituir)' : 'Cole a chave de API', autocomplete: 'off', style: 'flex:1;min-width:200px' });
  const needsKey = p.kind !== 'ollama';
  const modelsBox = h('div', {});
  const renderModels = () => {
    modelsBox.replaceChildren(
      ...p.models.map((m, i) => {
        const id = h('input', { type: 'text', value: m.id, 'aria-label': 'ID do modelo' });
        id.addEventListener('change', () => { m.id = id.value.trim(); void saveProviders(); });
        const t = h('input', { type: 'number', placeholder: 'temp.', title: 'Temperatura (opcional)', value: m.temperature ?? '', step: '0.1', min: '0', max: '2' });
        t.addEventListener('change', () => { m.temperature = t.value === '' ? undefined : Number(t.value); void saveProviders(); });
        const mt = h('input', { type: 'number', placeholder: 'máx. tokens', title: 'Máximo de tokens de saída (opcional)', value: m.maxTokens ?? '', min: '1' });
        mt.addEventListener('change', () => { m.maxTokens = mt.value === '' ? undefined : Number(mt.value); void saveProviders(); });
        return h('div', { class: 'model-row' }, id, t, mt, h('button', { class: 'icon-btn', title: 'Remover modelo', onclick: () => { p.models.splice(i, 1); void saveProviders(); renderModels(); } }, icon('x')));
      }),
    );
  };
  renderModels();
  const newModel = h('input', { type: 'text', placeholder: 'ID do modelo (ex.: gpt-4o, llama3.1:8b)', style: 'flex:1;min-width:200px' });
  const addModel = () => {
    const id = newModel.value.trim();
    if (!id || p.models.some((m) => m.id === id)) return;
    p.models.push({ id });
    newModel.value = '';
    void saveProviders();
    renderModels();
  };
  newModel.addEventListener('keydown', (e) => { if (e.key === 'Enter') addModel(); });

  const label = h('input', { type: 'text', value: p.label, style: 'font-weight:600;min-width:260px', 'aria-label': 'Nome do provedor' });
  label.addEventListener('change', () => { p.label = label.value.trim() || p.id; void saveProviders(); });
  const base = h('input', { type: 'text', value: p.baseUrl, style: 'width:100%', 'aria-label': 'URL base' });
  base.addEventListener('change', () => { p.baseUrl = base.value.trim(); void saveProviders(); });

  return h('div', { class: 'card' },
    h('div', { class: 'card-head' }, label, h('span', { class: 'badge' }, p.kind), h('span', { class: 'spacer' }),
      needsKey ? h('span', { class: `badge ${p.hasKey ? 'good' : ''}` }, p.hasKey ? 'chave salva ✓' : 'sem chave') : h('span', { class: 'badge' }, 'sem chave necessária'),
      sw('Ativo', p.enabled, (v) => { p.enabled = v; void saveProviders(); }),
      h('button', { class: 'icon-btn', title: 'Remover provedor', onclick: async () => {
        if (!(await confirmDialog('Remover provedor', `Remover "${p.label}" e sua chave salva?`, 'Remover', true))) return;
        await api('vault:delete', p.id).catch(() => {});
        s.providers = s.providers.filter((x) => x.id !== p.id);
        s.fallbacks = s.fallbacks.filter((f) => f.providerId !== p.id);
        await api('settings:setFallbacks', s.fallbacks);
        await saveProviders();
        render();
      } }, icon('trash'))),
    h('div', { class: 'grid2' }, h('span', {}, 'URL base'), base),
    needsKey || p.kind === 'openai-compatible' ? h('div', { class: 'grid2', style: 'margin-top:8px' }, h('span', {}, 'Chave de API'),
      h('div', { class: 'row' }, keyInput,
        h('button', { class: 'btn small primary', disabled: !s.vaultAvailable, onclick: async () => {
          const key = keyInput.value.trim();
          if (!key) return toast('Digite a chave primeiro.');
          try { await api('vault:set', { id: p.id, key }); p.hasKey = true; keyInput.value = ''; toast('Chave salva com criptografia do Windows.', 'good'); render(); } catch (e) { toast((e as Error).message, 'bad'); }
        } }, 'Salvar chave'),
        p.hasKey ? h('button', { class: 'btn small danger', onclick: async () => { await api('vault:delete', p.id); p.hasKey = false; render(); } }, 'Remover') : null)) : null,
    h('div', { style: 'margin-top:12px' }, h('div', { class: 'note' }, 'Modelos (ID · temperatura · máx. tokens — vazio usa o padrão do provedor)'), modelsBox,
      h('div', { class: 'row', style: 'margin-top:6px' }, newModel, h('button', { class: 'btn small', onclick: addModel }, 'Adicionar'),
        h('button', { class: 'btn small', onclick: async (e: Event) => {
          const btn = e.currentTarget as HTMLButtonElement;
          btn.disabled = true;
          try {
            const ids = await api<string[]>('providers:listModels', p.id);
            let added = 0;
            for (const id of ids) if (!p.models.some((m) => m.id === id)) { p.models.push({ id }); added++; }
            await saveProviders();
            renderModels();
            toast(`${ids.length} modelo(s) encontrados, ${added} adicionado(s).`, 'good');
          } catch (err) { toast((err as Error).message, 'bad', 7000); } finally { btn.disabled = false; }
        } }, 'Buscar modelos no provedor'))));
}

async function refreshNotes(): Promise<void> {
  if (!notesBox) return;
  const box = notesBox;
  box.replaceChildren();
  if (!state.project) { box.append(h('div', { class: 'note' }, 'Abra um projeto para ver e editar a base de conhecimento dele.')); return; }
  try {
    const notes = await api<{ id: number; text: string; created_at: number }[]>('notes:list');
    const input = h('input', { type: 'text', placeholder: 'Adicionar um fato ou preferência do projeto…', style: 'flex:1' });
    const add = async () => {
      const t = input.value.trim();
      if (!t) return;
      await api('notes:add', t);
      await refreshNotes();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') void add(); });
    box.append(
      ...notes.map((n) => h('div', { class: 'row', style: 'padding:3px 0' }, h('span', { style: 'flex:1' }, n.text), h('span', { class: 'note' }, fmtTime(n.created_at)),
        h('button', { class: 'icon-btn', title: 'Apagar nota', onclick: async () => { await api('notes:delete', n.id); await refreshNotes(); } }, icon('trash')))),
      ...(notes.length ? [] : [h('div', { class: 'note' }, 'Nenhuma nota ainda.')]),
      h('div', { class: 'row', style: 'margin-top:8px' }, input, h('button', { class: 'btn small', onclick: () => void add() }, 'Adicionar')),
    );
  } catch (e) {
    box.append(h('div', { class: 'note' }, (e as Error).message));
  }
}

export type { Selection };
