import { api, copyText, fmtBytes, fmtEta, fmtSpeed, h, icon, toast } from './dom';
import { markInstalling, refreshLocal } from './local';
import { CatalogModel, InstallProgress, bus, state } from './state';

/**
 * Tela de primeira abertura: escolher o modelo, acompanhar o download e resolver problemas.
 * Também serve de tela de progresso quando um modelo novo é instalado pelas configurações.
 */

interface ProgressUi {
  step: HTMLElement;
  title: HTMLElement;
  bar: HTMLElement;
  fill: HTMLElement;
  nums: HTMLElement;
  speed: HTMLElement;
  eta: HTMLElement;
  cancel: HTMLButtonElement;
}

let root: HTMLElement;
let selectedId = '';
let ui: ProgressUi | null = null;

export function initSetup(container: HTMLElement): void {
  root = container;
  const again = () => {
    if (state.view === 'setup') update();
  };
  bus.on('local-status', again);
  bus.on('local-changed', again);
}

/** Chamado quando a tela vai aparecer. */
export function openSetup(): void {
  ui = null;
  update();
}

function update(): void {
  const st = state.local.status;
  if (st.phase === 'installing') {
    if (ui) paintProgress(st.progress);
    else renderProgress();
  } else {
    ui = null;
    renderChoose();
  }
}

// ---- escolha do modelo --------------------------------------------------------------------------
const gb = (n: number) => `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} GB`;

function renderChoose(): void {
  const l = state.local;
  const st = l.status;
  if (!selectedId || !l.catalog.some((m) => m.id === selectedId)) selectedId = l.recommendedId;

  const options: { m: CatalogModel; label: HTMLElement }[] = l.catalog.map((m) => ({ m, label: modelOption(m, m.id === l.recommendedId) }));
  const install = h('button', { class: 'btn primary big', type: 'button', onclick: () => void startInstall() });
  const lowRam = h('div', { class: 'notice warn', role: 'status' }, icon('alert'), h('div', { class: 'grow' }));
  const sync = () => {
    const m = l.catalog.find((x) => x.id === selectedId)!;
    for (const o of options) {
      o.label.classList.toggle('on', o.m.id === selectedId);
      (o.label.querySelector('input') as HTMLInputElement).checked = o.m.id === selectedId;
    }
    install.replaceChildren(icon('download'), `Instalar a IA (baixar ${gb(m.approxGB)})`);
    const low = l.ramGB > 0 && m.minRamGB > l.ramGB;
    lowRam.hidden = !low;
    lowRam.lastElementChild!.textContent = `Este computador tem ${gb(l.ramGB)} de memória e este modelo pede cerca de ${m.minRamGB} GB. Ele pode ficar lento ou nem carregar. Se isso acontecer, escolha um menor.`;
  };
  for (const o of options) (o.label.querySelector('input') as HTMLInputElement).addEventListener('change', (e) => {
    if ((e.target as HTMLInputElement).checked) {
      selectedId = o.m.id;
      sync();
    }
  });

  const rec = l.catalog.find((m) => m.id === l.recommendedId);
  const problem =
    st.phase === 'error'
      ? h('div', { class: 'notice bad', role: 'alert' }, icon('alert'),
          h('div', { class: 'grow' }, h('b', {}, 'A instalação não terminou'), h('p', {}, st.detail ?? 'Ocorreu um erro.'),
            st.technical ? h('details', { class: 'tech' }, h('summary', {}, 'Detalhes técnicos'), h('pre', {}, st.technical),
              h('button', { class: 'btn small', type: 'button', onclick: () => void copyText(st.technical ?? '').then(() => toast('Detalhes copiados.', 'good', 1600), () => toast('Não consegui copiar.', 'bad')) }, icon('copy'), 'Copiar detalhes')) : null))
      : st.detail
        ? h('div', { class: 'notice', role: 'status' }, icon('check'), h('div', { class: 'grow' }, st.detail))
        : null;

  root.replaceChildren(
    h('div', { class: 'setup' },
      h('div', { class: 'setup-inner' },
        h('div', { class: 'setup-mark', 'aria-hidden': 'true' }, h('span', { class: 'brand-mark' })),
        h('h2', {}, 'Vamos instalar a IA no seu computador'),
        h('p', { class: 'lede' }, 'Ela roda aqui mesmo, sem conta e sem chave de API. A internet só é usada agora, para baixar. Depois disso, o Forge AI funciona offline.'),
        l.ramGB > 0 && rec ? h('p', { class: 'fine' }, `Este computador tem ${gb(l.ramGB)} de memória. Pré-selecionei o modelo que mais combina com ele (${rec.label}).`) : null,
        problem,
        h('div', { class: 'opts', role: 'radiogroup', 'aria-label': 'Modelo de IA' }, options.map((o) => o.label)),
        lowRam,
        h('div', { class: 'setup-cta' }, install,
          h('span', { class: 'fine' }, 'Também será baixado o motor que executa a IA (llama.cpp). Você pode cancelar e retomar depois.')),
        h('div', { class: 'setup-alt' },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => void importGguf() }, icon('folder'), 'Já tenho um arquivo de modelo (.gguf)'),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => void useOnline() }, icon('cloud'), 'Usar uma IA online com chave (avançado)')),
        h('div', { class: 'honest' },
          h('b', {}, 'O que esperar'),
          h('p', {}, 'Modelos que rodam no seu computador são menores que o Claude ou o ChatGPT. Eles escrevem bem scripts, jogos simples, mods e sites, mas em projetos grandes podem errar ou esquecer partes. Teste sempre o código antes de usar. Quanto mais memória e uma boa placa de vídeo, melhor e mais rápido.'))),
    ),
  );
  sync();
}

function modelOption(m: CatalogModel, recommended: boolean): HTMLElement {
  const input = h('input', { type: 'radio', name: 'model', value: m.id });
  return h('label', { class: 'opt' }, input,
    h('div', { class: 'grow' },
      h('div', { class: 'ttl' }, m.label, recommended ? h('span', { class: 'badge accent' }, 'Recomendado para este PC') : null),
      h('div', { class: 'sub' }, m.quality),
      h('div', { class: 'fine' }, `Velocidade: ${m.speed}. Memória sugerida: ${m.minRamGB} GB ou mais.`)),
    h('div', { class: 'size' }, gb(m.approxGB)));
}

async function startInstall(): Promise<void> {
  const m = state.local.catalog.find((x) => x.id === selectedId);
  if (!m) return;
  markInstalling();
  try {
    await api('local:install', { modelId: m.id });
  } catch (e) {
    toast((e as Error).message, 'bad', 8000);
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
    toast((e as Error).message, 'bad', 8000);
  }
}

async function useOnline(): Promise<void> {
  try {
    await api('settings:setMode', 'online');
    state.settings.mode = 'online';
    bus.emit('mode-changed');
    bus.emit('open-view', 'settings');
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
}

// ---- progresso ----------------------------------------------------------------------------------
function renderProgress(): void {
  const fill = h('div', { class: 'fill' });
  const u: ProgressUi = {
    step: h('div', { class: 'prog-step' }),
    title: h('div', { class: 'prog-title' }),
    bar: h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Progresso da instalação', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill),
    fill,
    nums: h('span', {}),
    speed: h('span', {}),
    eta: h('span', {}),
    cancel: h('button', { class: 'btn', type: 'button', onclick: () => void cancel() }, 'Cancelar'),
  };
  ui = u;
  root.replaceChildren(
    h('div', { class: 'setup' },
      h('div', { class: 'setup-inner' },
        h('div', { class: 'setup-mark forging', 'aria-hidden': 'true' }, h('span', { class: 'brand-mark' })),
        h('h2', {}, 'Instalando a IA'),
        h('p', { class: 'lede' }, 'Pode deixar o app aberto e fazer outra coisa. Se a conexão cair, o download tenta de novo sozinho. Se você cancelar, o que já foi baixado é aproveitado na próxima vez.'),
        h('div', { class: 'prog', 'aria-live': 'polite' }, u.step, u.title, u.bar, h('div', { class: 'prog-nums' }, u.nums, u.speed, u.eta)),
        h('div', { class: 'row' }, u.cancel),
        h('p', { class: 'fine' }, 'Arquivos grandes demoram. A velocidade depende da sua internet. Os modelos maiores têm vários GB.')),
    ),
  );
  paintProgress(state.local.status.progress);
}

function paintProgress(p?: InstallProgress): void {
  const u = ui;
  if (!u || !p) return;
  u.step.textContent = `Etapa ${p.step} de ${p.steps}`;
  u.title.textContent = p.label;
  const known = p.phase === 'download' && p.total > 0;
  const pct = known ? Math.min(100, (p.done / p.total) * 100) : 0;
  u.bar.classList.toggle('indet', !known);
  u.fill.style.width = known ? `${pct.toFixed(1)}%` : '';
  if (known) u.bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  else u.bar.removeAttribute('aria-valuenow');
  u.nums.textContent = known ? `${fmtBytes(p.done)} de ${fmtBytes(p.total)}` : '';
  u.speed.textContent = known ? fmtSpeed(p.speedBps) : '';
  const eta = known ? fmtEta(p.etaSec) : '';
  u.eta.textContent = eta ? (eta.startsWith('menos') ? `falta ${eta}` : `faltam cerca de ${eta}`) : '';
}

async function cancel(): Promise<void> {
  if (ui) ui.cancel.disabled = true;
  try {
    await api('local:cancel');
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
}
