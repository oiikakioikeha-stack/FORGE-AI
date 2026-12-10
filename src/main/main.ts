import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Store } from '../core/db';
import { CredentialVault } from '../core/vault';
import { Project, diffLines } from '../core/project';
import { runCommand } from '../core/runner';
import { classifyCommand, redactSecrets } from '../core/safety';
import { detectTestCommand, parseProblems, toProjectPath } from '../core/diagnostics';
import { ProviderRouter, Selection, createProvider, defaultProviders } from '../core/providers/registry';
import { ChatMessage, ProviderConfig } from '../core/providers/types';
import { AgentSettings, ApprovalRequest, DEFAULT_AGENT_SETTINGS, buildSystemPrompt, runAgent } from '../core/agent';

// ---------------------------------------------------------------- state
let win: BrowserWindow | null = null;
let store: Store;
let vault: CredentialVault;
let project: Project | null = null;

const dataDir = () => app.getPath('userData');

function log(...parts: unknown[]): void {
  try {
    fs.mkdirSync(path.join(dataDir(), 'logs'), { recursive: true });
    fs.appendFileSync(path.join(dataDir(), 'logs', 'forge.log'), `${new Date().toISOString()} ${redactSecrets(parts.map(String).join(' '))}\n`);
  } catch {
    /* logging must never crash the app */
  }
}

const send = (channel: string, data: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
};

function getProviderConfigs(withKeys = true): ProviderConfig[] {
  const saved = store.getSetting<ProviderConfig[] | null>('providers', null);
  const list = saved ?? defaultProviders();
  return list.map((p) => ({ ...p, apiKey: withKeys ? vault.get(p.id) : undefined }));
}

const getSelection = (): Selection => store.getSetting<Selection>('selection', { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' });
const getFallbacks = (): Selection[] => store.getSetting<Selection[]>('fallbacks', []);
const getAgentSettings = (): AgentSettings => ({ ...DEFAULT_AGENT_SETTINGS, ...store.getSetting<Partial<AgentSettings>>('agent', {}) });

function requireProject(): Project {
  if (!project) throw new Error('Nenhum projeto aberto. Abra uma pasta primeiro.');
  return project;
}
const projectKey = (p: Project) => (process.platform === 'win32' ? p.root.toLowerCase() : p.root);

// ---------------------------------------------------------------- approvals
const pendingApprovals = new Map<string, (ok: boolean) => void>();
let approvalSeq = 0;

async function requestApproval(req: ApprovalRequest): Promise<boolean> {
  const id = String(++approvalSeq);
  let payload: Record<string, unknown> = { id, ...req };
  if (req.kind === 'write' && project) {
    let old = '';
    try {
      old = project.readFile(req.path);
    } catch {
      /* new file */
    }
    payload = { ...payload, diff: diffLines(old, req.content).filter((d, i, a) => d.type !== 'same' || a.slice(Math.max(0, i - 2), i + 3).some((x) => x.type !== 'same')) };
  }
  return new Promise<boolean>((resolve) => {
    pendingApprovals.set(id, resolve);
    send('approval:request', payload);
  });
}

// ---------------------------------------------------------------- chat
const running = new Map<number, AbortController>();

function registerIpc(): void {
  const h = (channel: string, fn: (payload: any) => unknown | Promise<unknown>) =>
    ipcMain.handle(channel, async (_e, payload) => {
      try {
        return { ok: true, data: await fn(payload) };
      } catch (e) {
        log('ipc error', channel, (e as Error).message);
        return { ok: false, error: (e as Error).message };
      }
    });

  // ---- settings & providers
  h('settings:get', () => ({
    providers: getProviderConfigs(false).map((p) => ({ ...p, hasKey: vault.has(p.id) })),
    selection: getSelection(),
    fallbacks: getFallbacks(),
    agent: getAgentSettings(),
    ui: store.getSetting('ui', { autosave: true, autosaveSeconds: 3, fontSize: 14 }),
    vaultAvailable: vault.available,
    lastProject: store.getSetting<string | null>('lastProject', null),
  }));
  h('settings:setProviders', (providers: ProviderConfig[]) => {
    store.setSetting('providers', providers.map(({ apiKey: _k, ...rest }) => rest));
  });
  h('settings:setSelection', (s: Selection) => store.setSetting('selection', s));
  h('settings:setFallbacks', (f: Selection[]) => store.setSetting('fallbacks', f));
  h('settings:setAgent', (a: Partial<AgentSettings>) => {
    const clean: AgentSettings = { ...getAgentSettings(), ...a };
    clean.maxReviewRounds = Math.max(0, Math.min(20, Math.floor(clean.maxReviewRounds)));
    clean.commandTimeoutMs = Math.max(5_000, Math.min(1_800_000, Math.floor(clean.commandTimeoutMs)));
    store.setSetting('agent', clean);
  });
  h('settings:setUi', (u: unknown) => store.setSetting('ui', u));
  h('vault:set', ({ id, key }: { id: string; key: string }) => {
    if (!key) vault.delete(id);
    else vault.set(id, key.trim());
  });
  h('vault:delete', (id: string) => vault.delete(id));
  h('providers:listModels', async (id: string) => {
    const cfg = getProviderConfigs().find((p) => p.id === id);
    if (!cfg) throw new Error('Provedor não encontrado.');
    const prov = createProvider(cfg);
    if (!prov.listModels) throw new Error('Este provedor não oferece listagem automática de modelos; adicione o ID manualmente.');
    return prov.listModels();
  });

  // ---- project
  h('project:pick', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], title: 'Abrir pasta do projeto' });
    if (r.canceled || !r.filePaths[0]) return null;
    return openProject(r.filePaths[0]);
  });
  h('project:open', (dir: string) => openProject(dir));
  h('project:tree', () => requireProject().tree());
  h('project:search', ({ query, caseSensitive }: { query: string; caseSensitive?: boolean }) => requireProject().search(query, { caseSensitive }));
  h('project:testCommand', () => detectTestCommand(requireProject().root));

  // ---- files
  h('file:read', (rel: string) => requireProject().readFile(rel));
  h('file:write', ({ path: rel, content }: { path: string; content: string }) => requireProject().writeFile(rel, content));
  h('file:create', (rel: string) => {
    const p = requireProject();
    try {
      p.readFile(rel);
      throw new Error('Já existe um arquivo com esse nome.');
    } catch (e) {
      if ((e as Error).message.startsWith('Já existe')) throw e;
    }
    p.writeFile(rel, '');
  });
  h('file:trash', (rel: string) => requireProject().trash(rel));
  h('file:history', (rel: string) => requireProject().history(rel));
  h('file:diffWithBackup', ({ path: rel, id, current }: { path: string; id: string; current: string }) => diffLines(requireProject().readBackup(rel, id), current));
  h('file:restore', ({ path: rel, id }: { path: string; id: string }) => {
    const p = requireProject();
    p.restore(rel, id);
    return p.readFile(rel);
  });

  // ---- conversations & memory
  h('conv:list', () => store.listConversations(projectKey(requireProject())));
  h('conv:create', (title?: string) => store.createConversation(projectKey(requireProject()), title || 'Nova conversa'));
  h('conv:delete', (id: number) => store.deleteConversation(projectKey(requireProject()), id));
  h('conv:rename', ({ id, title }: { id: number; title: string }) => store.renameConversation(projectKey(requireProject()), id, title));
  h('conv:messages', (id: number) => store.getMessages(projectKey(requireProject()), id));
  h('notes:list', () => store.listNotes(projectKey(requireProject())));
  h('notes:add', (text: string) => store.addNote(projectKey(requireProject()), text));
  h('notes:delete', (id: number) => store.deleteNote(projectKey(requireProject()), id));

  // ---- AI
  h('chat:send', async ({ conversationId, text, contextPaths }: { conversationId: number; text: string; contextPaths: string[] }) => {
    const proj = requireProject();
    const key = projectKey(proj);
    const existing = store.getMessages(key, conversationId);
    if (existing.length === 0) store.renameConversation(key, conversationId, text.replace(/\s+/g, ' ').slice(0, 48));
    store.addMessage(key, conversationId, 'user', text);

    const history: ChatMessage[] = store
      .getMessages(key, conversationId)
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

    const ctxFiles: { path: string; content: string }[] = [];
    const skipped: string[] = [];
    for (const rel of contextPaths ?? []) {
      if (!proj.canShareWithModel(rel)) {
        skipped.push(rel);
        continue;
      }
      try {
        ctxFiles.push({ path: rel, content: proj.readFile(rel) });
      } catch {
        skipped.push(rel);
      }
    }
    const notes = store.relevantNotes(key, text).map((n) => n.text);
    const system = buildSystemPrompt(proj, ctxFiles, notes);

    const controller = new AbortController();
    running.set(conversationId, controller);
    const router = new ProviderRouter(() => getProviderConfigs(true));
    const settings = getAgentSettings();
    send('chat:event', { conversationId, type: 'status', text: skipped.length ? `Arquivos sensíveis/ilegíveis não enviados: ${skipped.join(', ')}` : 'Iniciando...' });

    try {
      const report = await runAgent(
        history,
        {
          project: proj,
          settings,
          signal: controller.signal,
          chat: (messages, onToken) =>
            router.chat(messages, getSelection(), getFallbacks(), { signal: controller.signal, onToken }, (from, to, reason) => {
              log('fallback', from.providerId, '->', to.providerId, reason);
              send('chat:event', { conversationId, type: 'status', text: `Provedor ${from.providerId} falhou; usando ${to.providerId}. (${redactSecrets(reason).slice(0, 160)})` });
            }),
          run: (command, timeoutMs) =>
            runCommand(command, {
              cwd: proj.root,
              timeoutMs,
              signal: controller.signal,
              onData: (chunk, stream) => send('terminal:data', { chunk, stream, source: 'ai' }),
            }),
          approve: requestApproval,
          onEvent: (e) => {
            if (e.type === 'command' && e.result) {
              send('chat:event', {
                conversationId,
                type: 'command',
                command: e.command,
                exitCode: e.result.exitCode,
                timedOut: e.result.timedOut,
                durationMs: e.result.durationMs,
                problems: collectProblems(proj, `${e.result.stdout}\n${e.result.stderr}`),
                output: `${e.result.stdout}\n${e.result.stderr}`.trim().slice(-20_000),
              });
            } else send('chat:event', { conversationId, ...e });
          },
        },
        system,
      );

      const labels = { testado: 'testado (um comando de verificação foi executado e passou)', analisado: 'analisado (revisado pela IA; nenhuma execução bem-sucedida)', gerado: 'gerado (não executado nem revisado)' } as const;
      const footer = [
        '',
        '---',
        `Status: ${labels[report.verification]}`,
        report.filesWritten.length ? `Arquivos gravados: ${report.filesWritten.join(', ')}` : '',
        report.rounds ? `Rodadas de revisão: ${report.rounds}` : '',
        report.unresolved.length ? `Pendências:\n${report.unresolved.map((u) => `- ${u}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      const full = (report.answer || '(sem texto na resposta)') + '\n' + footer;
      store.addMessage(key, conversationId, 'assistant', full, `${getSelection().providerId}/${getSelection().modelId}`);
      send('chat:done', { conversationId, report, text: full });
      return { ok: true };
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError';
      const msg = aborted ? 'Cancelado.' : (e as Error).message;
      if (!aborted) log('chat error', msg);
      send('chat:done', { conversationId, error: redactSecrets(msg), cancelled: aborted });
      return { ok: false };
    } finally {
      running.delete(conversationId);
    }
  });
  h('chat:cancel', (conversationId: number) => running.get(conversationId)?.abort());
  h('approval:respond', ({ id, ok }: { id: string; ok: boolean }) => {
    pendingApprovals.get(id)?.(!!ok);
    pendingApprovals.delete(id);
  });

  // ---- terminal (commands typed by the user)
  let termAbort: AbortController | null = null;
  h('terminal:run', async (command: string) => {
    const proj = requireProject();
    const verdict = classifyCommand(command);
    if (verdict.level === 'blocked') throw new Error(`Comando bloqueado pela política de segurança: ${verdict.reason}.`);
    termAbort = new AbortController();
    const result = await runCommand(command, {
      cwd: proj.root,
      timeoutMs: getAgentSettings().commandTimeoutMs,
      signal: termAbort.signal,
      onData: (chunk, stream) => send('terminal:data', { chunk, stream, source: 'user' }),
    });
    termAbort = null;
    return {
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      problems: collectProblems(proj, `${result.stdout}\n${result.stderr}`),
    };
  });
  h('terminal:cancel', () => termAbort?.abort());

  // ---- user data control
  h('data:export', async () => {
    const r = await dialog.showSaveDialog(win!, { defaultPath: 'forge-dados.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, JSON.stringify(store.exportAll(), null, 2));
    return r.filePath;
  });
  h('data:deleteProject', () => store.deleteProjectData(projectKey(requireProject())));
  h('data:deleteAll', () => {
    store.deleteAllData();
    vault.deleteAll();
    store.setSetting('providers', defaultProviders());
  });
  h('app:info', () => ({ version: app.getVersion(), dataDir: dataDir(), logFile: path.join(dataDir(), 'logs', 'forge.log') }));
  h('app:openDataDir', () => shell.openPath(dataDir()));
}

function collectProblems(proj: Project, output: string) {
  return parseProblems(output)
    .map((p) => ({ ...p, file: toProjectPath(proj.root, p.file) }))
    .filter((p): p is typeof p & { file: string } => p.file !== null)
    .slice(0, 200);
}

function openProject(dir: string) {
  const p = new Project(dir);
  project = p;
  store.setSetting('lastProject', p.root);
  log('project opened', p.root);
  return { root: p.root, name: p.name };
}

// ---------------------------------------------------------------- window
function createWindow(): void {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#14161a',
    title: 'Forge AI',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', (_e, d) => log('renderer gone', d.reason));
  void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('closed', () => (win = null));
}

process.on('uncaughtException', (e) => {
  log('uncaughtException', e.stack ?? e.message);
  try {
    dialog.showErrorBox('Erro inesperado', `${e.message}\n\nDetalhes em: ${path.join(dataDir(), 'logs', 'forge.log')}`);
  } catch {
    /* ignore */
  }
});
process.on('unhandledRejection', (e) => log('unhandledRejection', e instanceof Error ? e.stack : String(e)));

const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  void app.whenReady().then(() => {
    store = new Store(path.join(dataDir(), 'forge.sqlite'));
    vault = new CredentialVault(path.join(dataDir(), 'vault.json'), {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    });
    registerIpc();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    store?.close();
    app.quit();
  });
}
