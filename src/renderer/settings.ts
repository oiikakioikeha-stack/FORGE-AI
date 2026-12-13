import { api, confirmDialog, fmtBytes, h, icon, toast } from './dom';
import { markInstalling, refreshLocal } from './local';
import { AppInfo, InstalledModel, ProviderCfg, bus, describeLocal, state } from './state';

let root: HTMLElement;
let appInfo: AppInfo | null = null;
// Campos digitados que não podem se perder quando a tela é redesenhada (o status da IA muda sozinho).
let hfRepo = '';
let hfQuant = 'q4_k_m';
// As opções avançadas continuam abertas quando a tela é redesenhada (o status da IA muda sozinho).
let advOpen = false;

export function initSettings(container: HTMLElement): void {
  root = container;
  const again = () => {
    if (state.view === 'settings') render();
  };
  bus.on('local-changed', again);
  bus.on('mode-changed', again);
}

export async function openSettings(): Promise<void> {
  try {
    appInfo = await api<AppInfo>('app:info');
  } catch {
    appInfo = null;
  }
  render();
  try {
    await refreshLocal(); // espaço em disco e modelos atualizados
  } catch {
    /* a tela já foi desenhada com o que se sabia */
  }
}

const gb = (n: number) => `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} GB`;
const fail = (e: unknown) => toast((e as Error).message, 'bad', 8000);

function sw(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = h('input', { type: 'checkbox', checked });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'switch' }, input, label);
}

function section(title: string, lede?: string): HTMLElement {
  return h('section', { class: 'sec' }, h('h3', {}, title), lede ? h('p', { class: 'lede' }, lede) : null);
}

export function render(): void {
  if (!state.settings || !state.local) return;
  const inner = h('div', { class: 'settings-inner' },
    h('h2', {}, 'Configurações'),
    localSection(),
    modeSection(),
    dataSection(),
    aboutSection());
  const keep = root.firstElementChild?.scrollTop ?? 0;
  const wrap = h('div', { class: 'settings' }, inner);
  root.replaceChildren(wrap);
  wrap.scrollTop = keep;
}

// ---- IA no computador --------------------------------------------------------------------------
async function install(payload: { modelId?: string; repo?: string; quant?: string }): Promise<void> {
  try {
    markInstalling();
    await api('local:install', payload);
    bus.emit('open-view', 'setup');
  } catch (e) {
    fail(e);
    await refreshLocal().catch(() => undefined);
  }
}

async function importGguf(): Promise<void> {
  try {
    const name = await api<string | null>('local:import');
    if (name) {
      toast(`Modelo "${name}" adicionado.`, 'good');
      await refreshLocal();
    }
  } catch (e) {
    fail(e);
  }
}

function modelRow(m: InstalledModel): HTMLElement {
  const active = state.local.activeId === m.id;
  return h('li', { class: 'row-item' },
    h('div', { class: 'grow' },
      h('div', { class: 'ttl' }, m.label, active ? h('span', { class: 'badge good' }, 'em uso') : null, m.external ? h('span', { class: 'badge' }, 'arquivo seu') : null),
      h('div', { class: 'sub' }, m.external ? 'Arquivo que você importou. "Tirar da lista" não apaga o arquivo.' : `${fmtBytes(m.sizeBytes)} no disco`)),
    active ? null : h('button', { class: 'btn small', type: 'button', onclick: async () => {
      try {
        await api('local:use', m.id);
        await refreshLocal();
      } catch (e) {
        fail(e);
      }
    } }, 'Usar este modelo'),
    h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
      const msg = m.external ? `Tirar "${m.label}" da lista? O arquivo continua no seu computador.` : `Apagar o modelo "${m.label}" do disco (${fmtBytes(m.sizeBytes)})?`;
      if (!(await confirmDialog(m.external ? 'Tirar da lista' : 'Apagar modelo', msg, m.external ? 'Tirar da lista' : 'Apagar', true))) return;
      try {
        await api('local:remove', m.id);
        await refreshLocal();
      } catch (e) {
        fail(e);
      }
    } }, m.external ? 'Tirar da lista' : 'Apagar'));
}

function localSection(): HTMLElement {
  const l = state.local;
  const st = l.status;
  const d = describeLocal(st);
  const busy = st.phase === 'installing';
  const sec = section('IA no seu computador', 'Roda aqui, sem conta e sem chave de API. Depois de instalada, funciona sem internet.');

  const canStart = l.installed.length > 0 && (st.phase === 'installed' || st.phase === 'error');
  sec.append(
    h('div', { class: 'panel' },
      h('div', { class: 'status-row' },
        h('span', { class: `dot ${d.dot}`, 'aria-hidden': 'true' }),
        h('b', {}, d.text),
        st.phase === 'ready' ? h('span', { class: 'note' }, `${st.model ?? ''} (${st.mode === 'gpu' ? 'placa de vídeo' : 'processador'})`) : null,
        h('span', { class: 'grow' }),
        canStart ? h('button', { class: 'btn small', type: 'button', onclick: async () => {
          try {
            await api('local:start');
          } catch (e) {
            fail(e);
          }
        } }, icon('play'), st.phase === 'error' ? 'Tentar iniciar de novo' : 'Carregar agora') : null),
      st.detail && st.phase !== 'ready' ? h('p', { class: `note${st.phase === 'error' ? ' bad' : ''}` }, st.detail) : null,
      st.technical && st.phase === 'error' ? h('details', { class: 'tech' }, h('summary', {}, 'Detalhes técnicos'), h('pre', {}, st.technical)) : null,
      l.diskBytes > 0 ? h('p', { class: 'note' }, `Espaço usado pela IA: ${fmtBytes(l.diskBytes)}, em `, h('code', { class: 'inline' }, l.engineDir)) : null));

  sec.append(h('h4', {}, 'Modelos instalados'));
  sec.append(l.installed.length ? h('ul', { class: 'rows' }, l.installed.map(modelRow)) : h('p', { class: 'note' }, 'Nenhum modelo instalado ainda.'));

  const available = l.catalog.filter((m) => !l.installed.some((i) => i.id === m.id));
  const pick = h('select', { 'aria-label': 'Modelo para instalar' }, available.map((m) => h('option', { value: m.id }, `${m.label} (${gb(m.approxGB)}): ${m.quality}`)));
  sec.append(
    h('h4', {}, 'Adicionar outro modelo'),
    h('div', { class: 'row' },
      available.length ? [pick, h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => void install({ modelId: pick.value }) }, icon('download'), 'Baixar e instalar')] : h('span', { class: 'note' }, 'Todos os modelos da lista já estão instalados.'),
      h('button', { class: 'btn', type: 'button', onclick: () => void importGguf() }, icon('folder'), 'Usar um arquivo .gguf meu')),
    h('p', { class: 'note' }, 'Modelos maiores escrevem melhor, mas precisam de mais memória e demoram mais para responder. Só um modelo fica em uso por vez.'));

  const repo = h('input', { type: 'text', placeholder: 'autor/nome-do-repositorio-GGUF', value: hfRepo, 'aria-label': 'Repositório no Hugging Face', style: 'flex:1;min-width:240px' });
  const quant = h('input', { type: 'text', value: hfQuant, 'aria-label': 'Quantização', style: 'width:110px' });
  repo.addEventListener('input', () => { hfRepo = repo.value; });
  quant.addEventListener('input', () => { hfQuant = quant.value; });
  const adv = h('details', { class: 'adv' },
      h('summary', {}, 'Opções avançadas'),
      h('div', { class: 'adv-body' },
        sw('Usar só o processador (mais lento, mas funciona em qualquer computador)', l.cpuOnly, async (v) => {
          try {
            await api('local:setCpuOnly', v);
            await refreshLocal();
          } catch (e) {
            fail(e);
          }
        }),
        h('p', { class: 'note' }, 'Ative se a IA travar ou fechar sozinha ao carregar com a placa de vídeo.'),
        h('div', { class: 'field' },
          h('div', { class: 'ttl' }, 'Baixar um modelo de outro repositório do Hugging Face'),
          h('div', { class: 'row' }, repo, quant, h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => void install({ repo: repo.value, quant: quant.value }) }, icon('download'), 'Baixar')),
          h('p', { class: 'note' }, 'Use um repositório com arquivos .gguf (por exemplo, de outro modelo de código). A quantização q4_k_m é a mais comum. O app confere o tamanho e o SHA-256 do arquivo.')),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', onclick: async () => {
            if (!(await confirmDialog('Reinstalar o motor', 'Apagar o motor da IA e baixar a versão mais recente na próxima vez que a IA for carregada? Os modelos são mantidos.', 'Reinstalar'))) return;
            try {
              await api('local:resetRuntime');
              await refreshLocal();
              toast('O motor será baixado de novo ao carregar a IA.', 'good');
            } catch (e) {
              fail(e);
            }
          } }, icon('refresh'), 'Reinstalar o motor'),
          h('button', { class: 'btn', type: 'button', onclick: () => void api('app:openEngineDir').catch(fail) }, icon('folder'), 'Abrir a pasta da IA'),
          h('button', { class: 'btn', type: 'button', onclick: () => void api('app:showEngineLog').catch(fail) }, icon('file'), 'Ver o registro do motor')),
        h('div', { class: 'row' },
          h('button', { class: 'btn danger', type: 'button', onclick: async () => {
            if (!(await confirmDialog('Remover a IA do computador', `Apagar o motor e todos os modelos baixados${l.diskBytes > 0 ? ` (${fmtBytes(l.diskBytes)})` : ''}? Arquivos .gguf que você importou não são apagados. Suas conversas continuam.`, 'Remover tudo', true))) return;
            try {
              await api('local:wipe');
              await refreshLocal();
              toast('IA removida. Você pode instalar de novo quando quiser.', 'good');
            } catch (e) {
              fail(e);
            }
          } }, icon('trash'), 'Remover toda a IA do computador'))));
  adv.open = advOpen;
  adv.addEventListener('toggle', () => { advOpen = adv.open; });
  sec.append(adv);
  return sec;
}

// ---- de onde vem a IA ---------------------------------------------------------------------------
function modeSection(): HTMLElement {
  const s = state.settings;
  const sec = section('De onde vem a IA', 'Você pode trocar quando quiser. As conversas são as mesmas nos dois modos.');
  const option = (value: 'local' | 'online', title: string, sub: string) => {
    const input = h('input', { type: 'radio', name: 'mode', value, checked: s.mode === value });
    input.addEventListener('change', async () => {
      if (!input.checked) return;
      try {
        await api('settings:setMode', value);
        s.mode = value;
        bus.emit('mode-changed');
      } catch (e) {
        fail(e);
      }
    });
    return h('label', { class: `opt${s.mode === value ? ' on' : ''}` }, input, h('div', { class: 'grow' }, h('div', { class: 'ttl' }, title), h('div', { class: 'sub' }, sub)));
  };
  sec.append(h('div', { class: 'opts', role: 'radiogroup', 'aria-label': 'Origem da IA' },
    option('local', 'Neste computador (padrão)', 'Sem chave e sem conta. O que você escreve não sai do seu computador.'),
    option('online', 'Online, com a minha chave de API (avançado)', 'Usa Claude, GPT, Gemini ou outro serviço. Você precisa ter uma chave e o texto da conversa é enviado ao provedor escolhido.')));
  if (s.mode === 'online') sec.append(providersBlock());
  return sec;
}

const providersChanged = () => bus.emit('providers-changed');

async function saveProviders(): Promise<void> {
  try {
    await api('settings:setProviders', state.settings.providers.map(({ hasKey: _h, ...p }) => p));
    providersChanged();
  } catch (e) {
    fail(e);
  }
}

function allModels(): { value: string; label: string }[] {
  return state.settings.providers.filter((p) => p.enabled).flatMap((p) => p.models.map((m) => ({ value: `${p.id}::${m.id}`, label: `${p.label}: ${m.label || m.id}` })));
}

function providersBlock(): HTMLElement {
  const s = state.settings;
  const box = h('div', { class: 'online' });
  if (!s.vaultAvailable) {
    box.append(h('div', { class: 'notice warn' }, icon('alert'), h('div', { class: 'grow' }, 'A criptografia do Windows não está disponível: por segurança, chaves de API não podem ser salvas. Modelos locais (como o Ollama) continuam funcionando.')));
  }
  box.append(h('h4', {}, 'Provedores'));
  for (const p of s.providers) box.append(providerCard(p));
  box.append(h('button', { class: 'btn', type: 'button', onclick: () => {
    const id = `custom-${Date.now().toString(36)}`;
    s.providers.push({ id, kind: 'openai-compatible', label: 'Novo provedor (API compatível com OpenAI)', baseUrl: 'http://127.0.0.1:1234/v1', models: [], enabled: true });
    void saveProviders();
    render();
  } }, icon('plus'), 'Adicionar provedor compatível com OpenAI'));

  box.append(h('h4', {}, 'Modelo em uso e reserva'));
  const options = allModels();
  const primary = h('select', { 'aria-label': 'Modelo principal' }, options.map((o) => h('option', { value: o.value, selected: o.value === `${s.selection.providerId}::${s.selection.modelId}` }, o.label)));
  primary.addEventListener('change', () => {
    const [providerId, ...rest] = primary.value.split('::');
    s.selection = { providerId, modelId: rest.join('::') };
    void api('settings:setSelection', s.selection).catch(fail);
    providersChanged();
  });
  const fbList = h('div', {});
  const renderFb = () => {
    fbList.replaceChildren(
      ...(s.fallbacks.length ? [] : [h('p', { class: 'note' }, 'Sem reserva: se o modelo principal falhar, o erro aparece na conversa.')]),
      ...s.fallbacks.map((f, i) => h('div', { class: 'row' },
        h('span', { class: 'badge' }, `${i + 1}º`),
        h('span', { class: 'mono grow' }, `${f.providerId} / ${f.modelId}`),
        h('button', { class: 'btn small', type: 'button', disabled: i === 0, 'aria-label': 'Subir', onclick: () => { [s.fallbacks[i - 1], s.fallbacks[i]] = [s.fallbacks[i], s.fallbacks[i - 1]]; void api('settings:setFallbacks', s.fallbacks); renderFb(); } }, '↑'),
        h('button', { class: 'btn small', type: 'button', disabled: i === s.fallbacks.length - 1, 'aria-label': 'Descer', onclick: () => { [s.fallbacks[i + 1], s.fallbacks[i]] = [s.fallbacks[i], s.fallbacks[i + 1]]; void api('settings:setFallbacks', s.fallbacks); renderFb(); } }, '↓'),
        h('button', { class: 'btn small danger', type: 'button', onclick: () => { s.fallbacks.splice(i, 1); void api('settings:setFallbacks', s.fallbacks); renderFb(); } }, 'Remover'))),
    );
  };
  renderFb();
  const addFb = h('select', { 'aria-label': 'Adicionar modelo de reserva' }, h('option', { value: '' }, '+ adicionar modelo de reserva…'), options.map((o) => h('option', { value: o.value }, o.label)));
  addFb.addEventListener('change', () => {
    if (!addFb.value) return;
    const [providerId, ...rest] = addFb.value.split('::');
    s.fallbacks.push({ providerId, modelId: rest.join('::') });
    void api('settings:setFallbacks', s.fallbacks);
    addFb.value = '';
    renderFb();
  });
  box.append(h('div', { class: 'panel' },
    h('div', { class: 'row' }, h('span', { class: 'grow' }, 'Modelo principal'), primary),
    h('p', { class: 'note' }, 'Se o principal estiver fora do ar, sem chave válida ou sem cota, o app tenta os de reserva na ordem abaixo. Os limites de uso são os de cada provedor.'),
    fbList,
    addFb));
  return box;
}

function providerCard(p: ProviderCfg): HTMLElement {
  const s = state.settings;
  const keyInput = h('input', { type: 'password', placeholder: p.hasKey ? '•••••••• (salva: digite para substituir)' : 'Cole a chave de API', autocomplete: 'off', style: 'flex:1;min-width:200px' });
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
        return h('div', { class: 'model-row' }, id, t, mt, h('button', { class: 'icon-btn', type: 'button', title: 'Remover modelo', 'aria-label': 'Remover modelo', onclick: () => { p.models.splice(i, 1); void saveProviders(); renderModels(); } }, icon('x')));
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

  return h('div', { class: 'panel prov' },
    h('div', { class: 'card-head' }, label, h('span', { class: 'badge' }, p.kind), h('span', { class: 'grow' }),
      needsKey ? h('span', { class: `badge ${p.hasKey ? 'good' : ''}` }, p.hasKey ? 'chave salva' : 'sem chave') : h('span', { class: 'badge' }, 'sem chave necessária'),
      sw('Ativo', p.enabled, (v) => { p.enabled = v; void saveProviders(); }),
      h('button', { class: 'icon-btn', type: 'button', title: 'Remover provedor', 'aria-label': 'Remover provedor', onclick: async () => {
        if (!(await confirmDialog('Remover provedor', `Remover "${p.label}" e a chave salva dele?`, 'Remover', true))) return;
        await api('vault:delete', p.id).catch(() => undefined);
        s.providers = s.providers.filter((x) => x.id !== p.id);
        s.fallbacks = s.fallbacks.filter((f) => f.providerId !== p.id);
        await api('settings:setFallbacks', s.fallbacks).catch(() => undefined);
        await saveProviders();
        render();
      } }, icon('trash'))),
    h('div', { class: 'grid2' }, h('span', {}, 'Endereço'), base),
    needsKey || p.kind === 'openai-compatible' ? h('div', { class: 'grid2', style: 'margin-top:8px' }, h('span', {}, 'Chave de API'),
      h('div', { class: 'row' }, keyInput,
        h('button', { class: 'btn small primary', type: 'button', disabled: !s.vaultAvailable, onclick: async () => {
          const key = keyInput.value.trim();
          if (!key) return toast('Digite a chave primeiro.');
          try {
            await api('vault:set', { id: p.id, key });
            p.hasKey = true;
            keyInput.value = '';
            toast('Chave salva com a criptografia do Windows.', 'good');
            render();
          } catch (e) {
            fail(e);
          }
        } }, 'Salvar chave'),
        p.hasKey ? h('button', { class: 'btn small danger', type: 'button', onclick: async () => { await api('vault:delete', p.id); p.hasKey = false; render(); } }, 'Remover chave') : null)) : null,
    h('div', { style: 'margin-top:12px' },
      h('p', { class: 'note' }, 'Modelos (ID, temperatura e máximo de tokens; vazio usa o padrão do provedor)'),
      modelsBox,
      h('div', { class: 'row', style: 'margin-top:6px' }, newModel, h('button', { class: 'btn small', type: 'button', onclick: addModel }, 'Adicionar'),
        h('button', { class: 'btn small', type: 'button', onclick: async (e: Event) => {
          const btn = e.currentTarget as HTMLButtonElement;
          btn.disabled = true;
          try {
            const ids = await api<string[]>('providers:listModels', p.id);
            let added = 0;
            for (const id of ids) if (!p.models.some((m) => m.id === id)) { p.models.push({ id }); added++; }
            await saveProviders();
            renderModels();
            toast(`${ids.length} modelo(s) encontrados, ${added} adicionado(s).`, 'good');
          } catch (err) {
            fail(err);
          } finally {
            btn.disabled = false;
          }
        } }, 'Buscar modelos no provedor'))));
}

// ---- dados e sobre -----------------------------------------------------------------------------
function dataSection(): HTMLElement {
  const sec = section('Seus dados', 'Conversas e configurações ficam guardadas só neste computador.');
  sec.append(h('div', { class: 'row' },
    h('button', { class: 'btn', type: 'button', onclick: async () => {
      try {
        const f = await api<string | null>('data:export');
        if (f) toast(`Exportado para ${f}`, 'good', 6000);
      } catch (e) {
        fail(e);
      }
    } }, icon('download'), 'Exportar conversas (JSON)'),
    h('button', { class: 'btn', type: 'button', onclick: () => void api('app:openDataDir').catch(fail) }, icon('folder'), 'Abrir a pasta de dados'),
    h('button', { class: 'btn danger', type: 'button', onclick: async () => {
      if (!(await confirmDialog('Apagar todas as conversas', 'Apagar todas as conversas deste computador? Isso não pode ser desfeito.', 'Apagar conversas', true))) return;
      try {
        await api('data:deleteChats');
        state.conversations = [];
        bus.emit('conversations-changed');
        bus.emit('open-conversation', null);
        toast('Conversas apagadas.', 'good');
      } catch (e) {
        fail(e);
      }
    } }, icon('trash'), 'Apagar todas as conversas'),
    state.settings.providers.some((p) => p.hasKey) ? h('button', { class: 'btn danger', type: 'button', onclick: async () => {
      if (!(await confirmDialog('Apagar chaves de API', 'Apagar todas as chaves de API salvas neste computador?', 'Apagar chaves', true))) return;
      try {
        await api('data:deleteKeys');
        state.settings = await api<typeof state.settings>('settings:get');
        bus.emit('providers-changed');
        render();
        toast('Chaves apagadas.', 'good');
      } catch (e) {
        fail(e);
      }
    } }, icon('trash'), 'Apagar chaves de API') : null));
  return sec;
}

function aboutSection(): HTMLElement {
  const sec = section('Sobre');
  sec.append(h('div', { class: 'panel about' },
    h('div', { class: 'kv' }, h('span', {}, 'Versão'), h('b', {}, appInfo?.version ?? '?')),
    h('div', { class: 'kv' }, h('span', {}, 'Sistema'), h('b', {}, appInfo?.platform ?? '?')),
    h('div', { class: 'kv' }, h('span', {}, 'Dados'), h('code', { class: 'inline' }, appInfo?.dataDir ?? '?')),
    h('div', { class: 'kv' }, h('span', {}, 'IA e motor'), h('code', { class: 'inline' }, appInfo?.engineDir ?? '?')),
    h('p', { class: 'note' }, 'O Forge AI escreve código com ajuda de um modelo de IA e pode errar. Leia e teste o que ele gerar antes de usar, principalmente se for mexer em arquivos, contas ou dinheiro.')));
  return sec;
}
