import { $, api, confirmDialog, fmtTime, h, icon, modal, toast } from './dom';
import { CodeEditor } from './editor';
import { Problem, TreeNode, log, state } from './state';

let root: HTMLElement;
let editor: CodeEditor | null = null;
let treeEl: HTMLElement;
let tabsEl: HTMLElement;
let barEl: HTMLElement;
let emptyEl: HTMLElement;
let termOut: HTMLElement;
let termIn: HTMLInputElement;
let logsEl: HTMLElement;
let probsEl: HTMLElement;
let probTabCount: HTMLElement;
let testOut: HTMLElement;
let testBtn: HTMLButtonElement;
let searchResults: HTMLElement;
let sideMode: 'files' | 'search' = 'files';
const expanded = new Set<string>();
let selected: string | null = null;
let autosaveTimer: number | null = null;
let termRunning = false;
const termHistory: string[] = [];
let termHistIdx = 0;

export function initCode(container: HTMLElement): void {
  root = container;
  window.forge.listen('terminal:data', (d: { chunk: string; stream: 'stdout' | 'stderr'; source: 'ai' | 'user' }) => {
    appendTerm(d.chunk, d.stream === 'stderr' ? 'err' : d.source === 'ai' ? 'ai' : '');
  });
  document.addEventListener('forge:problems', renderProblems);
  document.addEventListener('forge:context-changed', () => renderTree());
  document.addEventListener('forge:files-changed', ((e: CustomEvent<string[]>) => void reloadOpen(e.detail)) as EventListener);
  state.hooks.log = (line) => {
    if (logsEl) {
      logsEl.append(h('div', {}, line));
      logsEl.scrollTop = logsEl.scrollHeight;
    }
  };
  state.hooks.openFile = (p, line) => void openFile(p, line);
  state.hooks.refreshTree = refreshTree;
  render();
}

export function onProjectChanged(): void {
  editor = null;
  selected = null;
  expanded.clear();
  render();
  void refreshTree();
}

function render(): void {
  root.replaceChildren();
  if (!state.project) {
    root.append(h('div', { class: 'empty', style: 'margin:auto' }, 'Abra uma pasta de projeto para usar o editor.', h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn primary', onclick: () => document.dispatchEvent(new CustomEvent('forge:pick-project')) }, icon('folder'), 'Abrir pasta'))));
    return;
  }
  treeEl = h('div', { class: 'side-list tree' });
  searchResults = h('div', { class: 'side-list', style: 'display:none' });
  const searchInput = h('input', { type: 'text', placeholder: 'Pesquisar no projeto…', 'aria-label': 'Pesquisar no projeto' });
  const doSearch = async () => {
    const q = searchInput.value.trim();
    if (!q) return;
    try {
      const hits = await api<{ path: string; line: number; text: string }[]>('project:search', { query: q });
      setSide('search');
      searchResults.replaceChildren(
        hits.length ? h('div', { class: 'note', style: 'padding:2px 10px' }, `${hits.length} resultado(s)`) : h('div', { class: 'empty' }, 'Nada encontrado.'),
        ...hits.map((x) => h('div', { class: 'hit', onclick: () => void openFile(x.path, x.line) }, h('div', { class: 'loc' }, `${x.path}:${x.line}`), h('div', { class: 'mono muted' }, x.text))),
      );
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') void doSearch(); });

  const sideTabs = h('div', { class: 'side-head' },
    h('span', { id: 'side-title' }, 'Explorador'),
    h('span', { class: 'row', style: 'gap:2px' },
      h('button', { class: 'icon-btn', title: 'Novo arquivo', onclick: () => void newFile() }, icon('plus')),
      h('button', { class: 'icon-btn', title: 'Atualizar', onclick: () => void refreshTree() }, icon('refresh')),
      h('button', { class: 'icon-btn', title: 'Alternar arquivos/resultados da pesquisa', onclick: () => setSide(sideMode === 'files' ? 'search' : 'files') }, icon('code')),
    ),
  );

  tabsEl = h('div', { class: 'tabs' });
  barEl = h('div', { class: 'editor-bar' });
  const host = h('div', { id: 'editor-host' });
  emptyEl = h('div', { class: 'editor-empty' }, h('div', {}, h('div', { style: 'font-size:16px;color:var(--text)' }, 'Nenhum arquivo aberto'), 'Escolha um arquivo no explorador.'));
  host.append(emptyEl);

  termOut = h('pre', { class: 'term-out' });
  termIn = h('input', { type: 'text', class: 'mono', placeholder: 'Digite um comando e pressione Enter (ex.: python main.py)', 'aria-label': 'Terminal' });
  termIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void runTerminal();
    else if (e.key === 'ArrowUp' && termHistory.length) { termHistIdx = Math.max(0, termHistIdx - 1); termIn.value = termHistory[termHistIdx] ?? ''; e.preventDefault(); }
    else if (e.key === 'ArrowDown' && termHistory.length) { termHistIdx = Math.min(termHistory.length, termHistIdx + 1); termIn.value = termHistory[termHistIdx] ?? ''; e.preventDefault(); }
  });
  testOut = h('pre', { class: 'term-out' }, 'Nenhum teste executado ainda.');
  testBtn = h('button', { class: 'btn small primary', onclick: () => void runTests() }, 'Executar testes');
  probsEl = h('div', { class: 'list-pane' });
  logsEl = h('div', { class: 'list-pane mono', style: 'font-size:12px' }, state.logs.map((l) => h('div', {}, l)));
  probTabCount = h('span', {});

  const panes: Record<string, HTMLElement> = {
    term: h('div', { class: 'bpane active', dataset: { pane: 'term' } }, termOut,
      h('div', { class: 'term-in' }, h('span', { class: 'mono', style: 'color:var(--accent)' }, '$'), termIn,
        h('button', { class: 'btn small', onclick: () => void api('terminal:cancel') }, 'Parar'),
        h('button', { class: 'btn small', onclick: () => (termOut.textContent = '') }, 'Limpar'))),
    tests: h('div', { class: 'bpane', dataset: { pane: 'tests' } }, h('div', { class: 'toolbar-row' }, testBtn, h('span', { id: 'test-cmd', class: 'muted mono' }), h('span', { id: 'test-badge' })), testOut),
    probs: h('div', { class: 'bpane', dataset: { pane: 'probs' } }, probsEl),
    logs: h('div', { class: 'bpane', dataset: { pane: 'logs' } }, logsEl),
  };
  const btabs = h('div', { class: 'btabs' },
    ...([['term', 'Terminal'], ['tests', 'Testes'], ['probs', 'Problemas'], ['logs', 'Logs']] as const).map(([id, label]) =>
      h('div', { class: `btab ${id === 'term' ? 'active' : ''}`, dataset: { tab: id }, onclick: () => showPane(id) }, label, id === 'probs' ? probTabCount : null)),
  );

  root.append(
    h('aside', { class: 'side explorer' },
      sideTabs,
      h('div', { class: 'search-box' }, searchInput, h('button', { class: 'btn small', onclick: () => void doSearch() }, 'Buscar')),
      treeEl, searchResults,
    ),
    h('div', { class: 'workbench' }, tabsEl, barEl, host, h('div', { class: 'bottom' }, btabs, ...Object.values(panes))),
  );

  editor = new CodeEditor(host, () => state.settings.ui.fontSize);
  editor.onChange = () => { renderTabs(); renderBar(); };
  editor.onSave = (p) => void saveFile(p);
  renderTabs();
  renderBar();
  renderProblems();
  restartAutosave();
  void showTestCommand();
  appendTerm(`Pasta do projeto: ${state.project.root}\n`, 'cmd');
}

function setSide(mode: 'files' | 'search'): void {
  sideMode = mode;
  treeEl.style.display = mode === 'files' ? '' : 'none';
  searchResults.style.display = mode === 'search' ? '' : 'none';
  $('#side-title').textContent = mode === 'files' ? 'Explorador' : 'Pesquisa';
}

function showPane(id: string): void {
  root.querySelectorAll('.btab').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.tab === id));
  root.querySelectorAll('.bpane').forEach((p) => p.classList.toggle('active', (p as HTMLElement).dataset.pane === id));
}

// ------------------------------------------------------------------ tree
export async function refreshTree(): Promise<void> {
  if (!state.project || !treeEl) return;
  try {
    state.tree = await api<TreeNode[]>('project:tree');
    renderTree();
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
}

function renderTree(): void {
  if (!treeEl) return;
  treeEl.replaceChildren();
  if (!state.tree.length) treeEl.append(h('div', { class: 'empty' }, 'Pasta vazia. Peça à IA para criar um projeto ou use o botão +.'));
  const walk = (nodes: TreeNode[], depth: number) => {
    for (const n of nodes) {
      const isDir = n.type === 'dir';
      const open = expanded.has(n.path);
      const inCtx = state.contextPaths.has(n.path);
      treeEl.append(
        h('div', { class: `tree-row ${selected === n.path ? 'sel' : ''}`, style: `padding-left:${6 + depth * 14}px`, title: n.path, onclick: () => {
          selected = n.path;
          if (isDir) { open ? expanded.delete(n.path) : expanded.add(n.path); renderTree(); }
          else void openFile(n.path);
        } },
          h('span', { class: 'twist' }, isDir ? (open ? '▾' : '▸') : ''),
          h('span', { class: 'nm' }, n.name),
          isDir ? null : h('button', { class: `icon-btn ctx-btn ${inCtx ? 'on' : ''}`, title: inCtx ? 'Remover do contexto da IA' : '+ contexto: enviar este arquivo à IA', onclick: (e: Event) => {
            e.stopPropagation();
            inCtx ? state.contextPaths.delete(n.path) : state.contextPaths.add(n.path);
            document.dispatchEvent(new CustomEvent('forge:context-changed'));
          } }, icon('paperclip')),
          h('button', { class: 'icon-btn ctx-btn', title: 'Mover para a lixeira do projeto', onclick: async (e: Event) => {
            e.stopPropagation();
            if (!(await confirmDialog('Remover', `Mover "${n.path}" para a lixeira do projeto (.forge/trash)? Dá para recuperar depois.`, 'Mover', true))) return;
            try {
              await api('file:trash', n.path);
              editor?.paths().filter((p) => p === n.path || p.startsWith(n.path + '/')).forEach((p) => editor!.close(p));
              renderTabs(); renderBar();
              await refreshTree();
            } catch (err) { toast((err as Error).message, 'bad'); }
          } }, icon('trash')),
        ),
      );
      if (isDir && open && n.children) walk(n.children, depth + 1);
    }
  };
  walk(state.tree, 0);
}

async function newFile(): Promise<void> {
  let name = '';
  const input = h('input', { type: 'text', placeholder: 'src/main.py', style: 'width:100%' });
  input.addEventListener('input', () => (name = input.value));
  modal({
    title: 'Novo arquivo',
    body: h('div', {}, h('p', { class: 'note' }, 'Caminho relativo à pasta do projeto. Pastas intermediárias são criadas automaticamente.'), input),
    actions: [
      { label: 'Cancelar', onClick: () => {} },
      { label: 'Criar', kind: 'primary', onClick: async () => {
        const p = name.trim().replace(/\\/g, '/');
        if (!p) return;
        try { await api('file:create', p); await refreshTree(); await openFile(p); } catch (e) { toast((e as Error).message, 'bad'); }
      } },
    ],
  });
  input.focus();
}

// ------------------------------------------------------------------ editing
export async function openFile(path: string, line?: number): Promise<void> {
  if (!state.project) return;
  document.dispatchEvent(new CustomEvent('forge:show-view', { detail: 'code' }));
  if (!editor) return;
  try {
    if (!editor.paths().includes(path)) editor.open(path, await api<string>('file:read', path));
    else editor.switchTo(path);
    selected = path;
    emptyEl.style.display = 'none';
    renderTabs(); renderBar(); renderTree();
    if (line) setTimeout(() => editor?.goTo(line), 30);
  } catch (e) {
    toast((e as Error).message, 'bad');
  }
}

async function saveFile(path: string, silent = false): Promise<void> {
  if (!editor) return;
  const content = editor.text(path);
  try {
    await api('file:write', { path, content });
    editor.markSaved(path, content);
    renderTabs(); renderBar();
    if (!silent) toast(`Salvo: ${path}`, 'good', 1800);
  } catch (e) {
    toast(`Não foi possível salvar: ${(e as Error).message}`, 'bad');
  }
}

async function reloadOpen(paths: string[]): Promise<void> {
  if (!editor) return;
  for (const p of paths) {
    if (!editor.paths().includes(p)) continue;
    try {
      const disk = await api<string>('file:read', p);
      if (editor.isDirty(p) && editor.text(p) !== disk) {
        toast(`"${p}" foi alterado pela IA, mas você tem edições não salvas nele. Salve para sobrescrever ou feche a aba para ver a versão da IA.`, 'info', 7000);
      } else editor.replace(p, disk);
    } catch { /* file may have been removed */ }
  }
  renderTabs(); renderBar();
}

function renderTabs(): void {
  if (!tabsEl || !editor) return;
  tabsEl.replaceChildren(
    ...editor.paths().map((p) =>
      h('div', { class: `tab ${p === editor!.current ? 'active' : ''}`, title: p, onclick: () => { editor!.switchTo(p); selected = p; renderTabs(); renderBar(); } },
        p.split('/').pop(),
        editor!.isDirty(p) ? h('span', { class: 'mod', title: 'Alterações não salvas' }, '●') : null,
        h('span', { class: 'x', title: 'Fechar', onclick: async (e: Event) => {
          e.stopPropagation();
          if (editor!.isDirty(p) && !(await confirmDialog('Fechar sem salvar?', `"${p}" tem alterações não salvas.`, 'Descartar', true))) return;
          editor!.close(p);
          if (!editor!.current) emptyEl.style.display = '';
          renderTabs(); renderBar();
        } }, '×')),
    ),
  );
}

function renderBar(): void {
  if (!barEl || !editor) return;
  const p = editor.current;
  barEl.replaceChildren();
  if (!p) { barEl.style.display = 'none'; return; }
  barEl.style.display = 'flex';
  const inCtx = state.contextPaths.has(p);
  barEl.append(
    h('span', { class: 'mono muted' }, p),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn small', onclick: () => void saveFile(p) }, icon('save'), editor.isDirty(p) ? 'Salvar*' : 'Salvar'),
    h('button', { class: 'btn small', onclick: () => void showHistory(p) }, icon('history'), 'Histórico'),
    h('button', { class: 'btn small', onclick: () => { inCtx ? state.contextPaths.delete(p) : state.contextPaths.add(p); document.dispatchEvent(new CustomEvent('forge:context-changed')); renderBar(); } }, icon('paperclip'), inCtx ? 'Tirar do contexto' : '+ contexto da IA'),
  );
}

async function showHistory(path: string): Promise<void> {
  const versions = await api<{ id: string; at: number }[]>('file:history', path);
  const view = h('div', { class: 'diff', style: 'margin-top:10px;min-height:120px' }, h('div', { class: 'muted' }, 'Selecione uma versão para comparar com o conteúdo atual do editor.'));
  let chosen: string | null = null;
  const list = h('div', {}, versions.length ? null : h('div', { class: 'empty' }, 'Ainda não há versões anteriores. Elas são criadas automaticamente a cada gravação.'),
    ...versions.map((v) => h('div', { class: 'hit', onclick: async () => {
      chosen = v.id;
      const d = await api<{ type: string; text: string }[]>('file:diffWithBackup', { path, id: v.id, current: editor!.text(path) });
      view.replaceChildren(...d.map((x) => h('div', { class: x.type === 'same' ? '' : x.type }, `${x.type === 'add' ? '+ ' : x.type === 'del' ? '- ' : '  '}${x.text}`)));
    } }, `Versão de ${fmtTime(v.at)}`)));
  modal({
    title: `Histórico: ${path}`,
    body: h('div', {}, h('p', { class: 'note' }, 'Linhas em vermelho existem na versão antiga e não no editor; em verde, o contrário.'), list, view),
    actions: [
      { label: 'Fechar', onClick: () => {} },
      { label: 'Restaurar versão selecionada', kind: 'primary', onClick: async () => {
        if (!chosen) return toast('Selecione uma versão primeiro.');
        try {
          const content = await api<string>('file:restore', { path, id: chosen });
          editor!.replace(path, content);
          renderTabs(); renderBar();
          toast('Versão restaurada. O conteúdo anterior também ficou no histórico.', 'good');
        } catch (e) { toast((e as Error).message, 'bad'); }
      } },
    ],
  });
}

function restartAutosave(): void {
  if (autosaveTimer !== null) clearInterval(autosaveTimer);
  autosaveTimer = null;
  const ui = state.settings.ui;
  if (!ui.autosave) return;
  autosaveTimer = window.setInterval(() => {
    if (!editor) return;
    for (const p of editor.paths()) if (editor.isDirty(p)) void saveFile(p, true);
  }, Math.max(1, ui.autosaveSeconds) * 1000);
}
export { restartAutosave };

// ------------------------------------------------------------------ terminal / tests / problems
function appendTerm(text: string, cls = ''): void {
  if (!termOut) return;
  termOut.append(cls ? h('span', { class: cls }, text) : document.createTextNode(text));
  if (termOut.childNodes.length > 4000) termOut.firstChild?.remove();
  termOut.scrollTop = termOut.scrollHeight;
}

async function runTerminal(): Promise<void> {
  const cmd = termIn.value.trim();
  if (!cmd || termRunning) return;
  termHistory.push(cmd);
  termHistIdx = termHistory.length;
  termIn.value = '';
  appendTerm(`\n$ ${cmd}\n`, 'cmd');
  termRunning = true;
  try {
    const r = await api<{ exitCode: number | null; timedOut: boolean; durationMs: number; problems: Problem[] }>('terminal:run', cmd);
    appendTerm(`[${r.timedOut ? 'tempo esgotado' : `saída ${r.exitCode}`} · ${(r.durationMs / 1000).toFixed(1)}s]\n`, 'cmd');
    state.problems = r.problems;
    renderProblems();
    log(`Terminal: ${cmd} → ${r.exitCode}`);
  } catch (e) {
    appendTerm(`${(e as Error).message}\n`, 'err');
  } finally {
    termRunning = false;
  }
}

async function showTestCommand(): Promise<void> {
  try {
    const cmd = await api<string | null>('project:testCommand');
    const el = document.getElementById('test-cmd');
    if (el) el.textContent = cmd ? `comando detectado: ${cmd}` : 'nenhum comando de teste detectado — use o terminal ou peça à IA para criar testes';
    testBtn.disabled = !cmd;
    testBtn.dataset.cmd = cmd ?? '';
  } catch { /* project may be closing */ }
}

async function runTests(): Promise<void> {
  const cmd = testBtn.dataset.cmd;
  if (!cmd) return;
  testBtn.disabled = true;
  testOut.textContent = `$ ${cmd}\n`;
  const badge = document.getElementById('test-badge')!;
  badge.replaceChildren(h('span', { class: 'badge' }, 'executando…'));
  const off = window.forge.listen('terminal:data', (d: { chunk: string }) => { testOut.append(document.createTextNode(d.chunk)); testOut.scrollTop = testOut.scrollHeight; });
  try {
    const r = await api<{ exitCode: number | null; timedOut: boolean; durationMs: number; problems: Problem[] }>('terminal:run', cmd);
    const ok = r.exitCode === 0 && !r.timedOut;
    badge.replaceChildren(h('span', { class: `badge ${ok ? 'good' : 'bad'}` }, r.timedOut ? 'tempo esgotado' : ok ? `passou · ${(r.durationMs / 1000).toFixed(1)}s` : `falhou (saída ${r.exitCode})`));
    state.problems = r.problems;
    renderProblems();
  } catch (e) {
    testOut.append(h('span', { class: 'err' }, `\n${(e as Error).message}\n`));
    badge.replaceChildren(h('span', { class: 'badge bad' }, 'erro'));
  } finally {
    off();
    testBtn.disabled = false;
  }
}

function renderProblems(): void {
  if (!probsEl) return;
  const ps = state.problems;
  probTabCount.replaceChildren(...(ps.length ? [h('span', { class: 'count' }, String(ps.length))] : []));
  probsEl.replaceChildren(
    ...(ps.length
      ? ps.map((p) => h('div', { class: `prob ${p.severity}`, onclick: () => void openFile(p.file, p.line) }, h('span', { class: 'sev' }), h('div', {}, h('span', { class: 'loc' }, `${p.file}:${p.line}${p.column ? ':' + p.column : ''}`), h('div', {}, p.message))))
      : [h('div', { class: 'empty' }, 'Nenhum erro detectado na última execução.')]),
  );
}
