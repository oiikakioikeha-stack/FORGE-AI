import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from 'electron';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Store } from '../core/db';
import { CredentialVault } from '../core/vault';
import { redactSecrets } from '../core/safety';
import { ProviderRouter, Selection, createProvider, defaultProviders } from '../core/providers/registry';
import { ChatMessage, ProviderConfig } from '../core/providers/types';
import { EngineManager, RuntimeKind } from '../core/engine';
import { LocalAI, LocalNotReadyError } from '../core/localai';
import { abortError, isAbort } from '../core/server';
import { MODELS, customEntry, findModel, recommendModel } from '../core/catalog';
import { fitHistory, replyBudget } from '../core/history';
import { CONTINUE_PROMPT, SYSTEM_PROMPT } from '../core/prompt';
import { mergeContinuation, titleFromRequest } from '../core/blocks';
import { createZip } from '../core/zip';

// Variáveis de ambiente só para desenvolvimento e testes automatizados.
if (process.env.FORGE_USER_DATA) app.setPath('userData', process.env.FORGE_USER_DATA);

// ---------------------------------------------------------------- estado
/** Todas as conversas ficam num espaço único (o app não trabalha mais com pastas de projeto). */
const KEY = 'geral';
const ONLINE_CTX = 60_000;
const ONLINE_REPLY = 8_000;
const MAX_TEXT = 200_000;
const MAX_FILE_BYTES = 50 * 1024 * 1024;

let win: BrowserWindow | null = null;
let store: Store;
let vault: CredentialVault;
let engine: EngineManager;
let ai: LocalAI;

const dataDir = () => app.getPath('userData');
const totalRamGB = () => Number(process.env.FORGE_RAM_GB) || os.totalmem() / 2 ** 30;

/** Modelos e motor ocupam vários GB: no Windows ficam em "Local" (não são copiados em perfis de rede). */
function engineDir(): string {
  if (process.env.FORGE_ENGINE_DIR) return process.env.FORGE_ENGINE_DIR;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, 'Forge AI', 'engine');
  return path.join(dataDir(), 'engine');
}

function log(...parts: unknown[]): void {
  try {
    fs.mkdirSync(path.join(dataDir(), 'logs'), { recursive: true });
    fs.appendFileSync(path.join(dataDir(), 'logs', 'forge.log'), `${new Date().toISOString()} ${redactSecrets(parts.map(String).join(' '))}\n`);
  } catch {
    /* o registro nunca pode derrubar o app */
  }
}

const send = (channel: string, data: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
};

// ---------------------------------------------------------------- configurações
type Mode = 'local' | 'online';
const getMode = (): Mode => (store.getSetting<Mode>('mode', 'local') === 'online' ? 'online' : 'local');
const getCpuOnly = (): boolean => store.getSetting<boolean>('cpuOnly', false) === true;

function getProviderConfigs(withKeys = true): ProviderConfig[] {
  const saved = store.getSetting<ProviderConfig[] | null>('providers', null);
  const list = saved ?? defaultProviders();
  return list.map((p) => ({ ...p, apiKey: withKeys ? vault.get(p.id) : undefined }));
}
const getSelection = (): Selection => store.getSetting<Selection>('selection', { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' });
const getFallbacks = (): Selection[] => store.getSetting<Selection[]>('fallbacks', []);

function localInfo() {
  const ram = totalRamGB();
  const runtimes = (['gpu', 'cpu'] as RuntimeKind[]).flatMap((k) => {
    const r = engine.runtimeInfo(k);
    return r && engine.runtimeExe(k) ? [{ kind: k, tag: r.tag, asset: r.asset }] : [];
  });
  return {
    status: ai.status(),
    ramGB: Math.round(ram * 10) / 10,
    platform: process.platform,
    recommendedId: recommendModel(ram).id,
    catalog: MODELS.map(({ id, label, approxGB, minRamGB, speed, quality }) => ({ id, label, approxGB, minRamGB, speed, quality })),
    installed: engine.models().map((m) => ({ id: m.id, label: m.label, repo: m.repo, sizeBytes: m.sizeBytes, external: !!m.external })),
    activeId: engine.activeModel()?.model.id ?? null,
    diskBytes: engine.diskBytes(),
    runtimes,
    launch: engine.launchPref() ?? null,
    cpuOnly: getCpuOnly(),
    engineDir: engine.root,
  };
}

// ---------------------------------------------------------------- conversa
const running = new Map<number, AbortController>();

/** Espera uma promessa, mas desiste (com AbortError) assim que o usuário apertar "Parar". */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError('Interrompido.'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError('Interrompido.'));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** Inicializações em segundo plano: só vale registrar falhas de verdade (parar de propósito não é falha). */
const bgFailed = (what: string) => (e: unknown) => {
  if (!isAbort(e)) log(`${what} failed`, (e as Error).message);
};

/**
 * Carrega a IA em segundo plano quando o app está no modo local e ela está instalada mas parada,
 * para já estar pronta quando o usuário escrever. Em modo online o motor local não ocupa memória à toa.
 */
function warmUp(what: string): void {
  if (getMode() !== 'local' || ai.status().phase !== 'installed') return;
  void ai.start().catch(bgFailed(what));
}

const asString = (v: unknown, max = 10_000): string => {
  if (typeof v !== 'string') throw new Error('Pedido inválido.');
  if (v.length > max) throw new Error('Texto grande demais.');
  return v;
};
const asId = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error('Pedido inválido.');
  return v;
};

function lastAssistant(conversationId: number) {
  const rows = store.getMessages(KEY, conversationId);
  const last = rows[rows.length - 1];
  return last && last.role === 'assistant' ? last : null;
}

/** Grava a resposta; numa continuação, anexa à resposta anterior (o usuário vê uma só mensagem). */
function persistAnswer(conversationId: number, isContinue: boolean, text: string, model: string, finish: string): { id: number; text: string } {
  if (isContinue) {
    const last = lastAssistant(conversationId);
    if (last) {
      const merged = mergeContinuation(last.content, text);
      store.updateMessage(KEY, conversationId, last.id, merged, finish);
      return { id: last.id, text: merged };
    }
  }
  return { id: store.addMessage(KEY, conversationId, 'assistant', text, model, finish), text };
}

async function generate(conversationId: number, isContinue: boolean): Promise<void> {
  const controller = new AbortController();
  running.set(conversationId, controller);
  let streamed = '';
  let pending = '';
  let timer: NodeJS.Timeout | null = null;
  // Junta pedaços de texto por alguns milissegundos para não encher o canal entre processos.
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) {
      send('chat:event', { conversationId, type: 'token', text: pending });
      pending = '';
    }
  };
  const onToken = (t: string) => {
    streamed += t;
    pending += t;
    if (!timer) timer = setTimeout(flush, 35);
  };
  const status = (text: string) => send('chat:event', { conversationId, type: 'status', text });
  const mode = getMode();
  let modelLabel = mode === 'local' ? 'IA local' : '';

  try {
    const history: ChatMessage[] = store
      .getMessages(KEY, conversationId)
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
    if (isContinue) history.push({ role: 'user', content: CONTINUE_PROMPT });

    let router: ProviderRouter;
    let primary: Selection;
    let fallbacks: Selection[] = [];
    let ctx: number;
    let reply: number;
    if (mode === 'local') {
      if (!ai.isReady()) status('Carregando a IA no seu computador… (pode levar alguns instantes)');
      let cfg: ProviderConfig;
      try {
        // "Parar" vale também enquanto a IA ainda está carregando (ela segue carregando para a próxima mensagem).
        cfg = await untilAborted(ai.ensureReady(), controller.signal);
      } catch (e) {
        if (isAbort(e) && !controller.signal.aborted) {
          throw new Error('A IA foi reiniciada por uma mudança nas configurações enquanto carregava. Envie a mensagem de novo.');
        }
        throw e;
      }
      router = new ProviderRouter(() => [cfg]);
      primary = { providerId: 'local', modelId: 'local' };
      ctx = ai.contextSize();
      reply = replyBudget(ctx);
      modelLabel = `${cfg.models[0].label ?? 'IA local'} (local)`;
    } else {
      router = new ProviderRouter(() => getProviderConfigs(true));
      primary = getSelection();
      fallbacks = getFallbacks();
      ctx = ONLINE_CTX;
      reply = ONLINE_REPLY;
      modelLabel = `${primary.providerId}/${primary.modelId}`;
    }
    status('Escrevendo…');
    const { messages, dropped } = fitHistory({ role: 'system', content: SYSTEM_PROMPT }, history, ctx, reply);
    if (dropped > 0) status('A conversa ficou longa: as mensagens mais antigas não foram enviadas à IA, para caber na memória dela.');

    const result = await router.chat(messages, primary, fallbacks, { signal: controller.signal, onToken }, (from, to, reason) => {
      log('fallback', from.providerId, '->', to.providerId, reason);
      status(`${from.providerId} falhou; usando ${to.providerId}. (${redactSecrets(reason).slice(0, 160)})`);
      modelLabel = `${to.providerId}/${to.modelId}`;
    });
    flush();
    if (!result.text.trim()) throw new Error('A IA não devolveu nenhum texto. Tente reformular o pedido.');
    // O servidor local sempre informa o motivo do fim; se faltou, a conexão caiu no meio.
    const finish = result.finishReason === 'length' ? 'length' : mode === 'local' && !result.finishReason ? 'cancelled' : 'stop';
    const saved = persistAnswer(conversationId, isContinue, result.text, modelLabel, finish);
    send('chat:done', { conversationId, messageId: saved.id, text: saved.text, finish, model: modelLabel });
  } catch (e) {
    flush();
    const err = e as Error;
    const aborted = err.name === 'AbortError';
    // O que já foi escrito não se perde: fica salvo e dá para pedir "Continuar".
    const saved = streamed.trim() ? persistAnswer(conversationId, isContinue, streamed, modelLabel, 'cancelled') : null;
    if (!aborted) log('chat error', err.message);
    send('chat:done', {
      conversationId,
      messageId: saved?.id,
      text: saved?.text,
      finish: saved ? 'cancelled' : undefined,
      model: modelLabel,
      cancelled: aborted,
      error: aborted ? undefined : redactSecrets(err.message),
      needsSetup: err instanceof LocalNotReadyError,
    });
  } finally {
    if (timer) clearTimeout(timer);
    running.delete(conversationId);
  }
}

// ---------------------------------------------------------------- IPC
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

  // ---- IA local
  h('local:info', () => localInfo());
  h('local:install', (p: { modelId?: string; repo?: string; quant?: string }) => {
    const entry = p?.modelId ? findModel(asString(p.modelId, 100)) : customEntry(asString(p?.repo, 300), typeof p?.quant === 'string' ? p.quant : 'q4_k_m');
    if (!entry) throw new Error('Modelo desconhecido.');
    if (ai.isInstalling()) throw new Error('Já existe uma instalação em andamento.');
    void ai.install(entry).then((ok) => {
      if (ok) warmUp('start after install');
    });
    return { started: true };
  });
  h('local:cancel', () => ai.cancelInstall());
  h('local:start', async () => {
    await ai.start();
  });
  h('local:use', async (id: string) => {
    await ai.switchModel(asString(id, 200));
    warmUp('start after switch');
  });
  h('local:remove', async (id: string) => {
    await ai.removeModel(asString(id, 200));
    warmUp('start after remove');
  });
  h('local:import', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Escolher um modelo .gguf', properties: ['openFile'], filters: [{ name: 'Modelo GGUF', extensions: ['gguf'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    await ai.importModel(r.filePaths[0]);
    warmUp('start after import');
    return path.basename(r.filePaths[0]);
  });
  h('local:setCpuOnly', async (v: boolean) => {
    store.setSetting('cpuOnly', v === true);
    await ai.stop();
    warmUp('restart');
  });
  h('local:resetRuntime', async () => {
    await ai.resetRuntime();
    warmUp('restart after reset');
  });
  h('local:wipe', () => ai.wipe());

  // ---- configurações
  h('settings:get', () => ({
    mode: getMode(),
    providers: getProviderConfigs(false).map((p) => ({ ...p, hasKey: vault.has(p.id) })),
    selection: getSelection(),
    fallbacks: getFallbacks(),
    vaultAvailable: vault.available,
  }));
  h('settings:setMode', async (m: string) => {
    const mode: Mode = m === 'online' ? 'online' : 'local';
    store.setSetting('mode', mode);
    if (mode === 'online') await ai.stop(); // libera a memória do modelo local enquanto não for usado
    else warmUp('start after mode change');
  });
  h('settings:setProviders', (providers: ProviderConfig[]) => {
    store.setSetting('providers', providers.map(({ apiKey: _k, ...rest }) => rest));
  });
  h('settings:setSelection', (s: Selection) => store.setSetting('selection', s));
  h('settings:setFallbacks', (f: Selection[]) => store.setSetting('fallbacks', f));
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

  // ---- conversas
  h('conv:list', () => store.listConversations(KEY));
  h('conv:create', () => store.createConversation(KEY, 'Nova conversa'));
  h('conv:delete', (id: number) => store.deleteConversation(KEY, asId(id)));
  h('conv:rename', ({ id, title }: { id: number; title: string }) => store.renameConversation(KEY, asId(id), asString(title, 200).trim() || 'Conversa'));
  h('conv:messages', (id: number) => store.getMessages(KEY, asId(id)));

  h('chat:send', ({ conversationId, text, mode }: { conversationId: number; text?: string; mode?: 'new' | 'continue' }) => {
    const id = asId(conversationId);
    if (running.size > 0) throw new Error('Aguarde a resposta atual terminar (ou clique em Parar).');
    const isContinue = mode === 'continue';
    const rows = store.getMessages(KEY, id);
    if (isContinue) {
      if (!lastAssistant(id)) throw new Error('Não há uma resposta para continuar.');
    } else {
      const t = asString(text, MAX_TEXT);
      if (!t.trim()) throw new Error('Escreva uma mensagem.');
      if (rows.length === 0) store.renameConversation(KEY, id, titleFromRequest(t));
      store.addMessage(KEY, id, 'user', t);
    }
    void generate(id, isContinue);
    return { started: true };
  });
  // Tenta de novo a última pergunta quando a IA não chegou a responder (ex.: o motor falhou ao iniciar).
  h('chat:retry', (conversationId: number) => {
    const id = asId(conversationId);
    if (running.size > 0) throw new Error('Aguarde a resposta atual terminar (ou clique em Parar).');
    const rows = store.getMessages(KEY, id);
    const last = rows[rows.length - 1];
    if (!last || last.role !== 'user') throw new Error('Não há uma pergunta sem resposta nesta conversa.');
    void generate(id, false);
    return { started: true };
  });
  h('chat:cancel', (id: number) => running.get(asId(id))?.abort());

  // ---- salvar o que a IA escreveu
  // Copiar pelo processo principal funciona mesmo quando a janela está sem foco.
  h('clipboard:write', (text: string) => {
    clipboard.writeText(asString(text, MAX_FILE_BYTES));
  });
  const fileName = (n: unknown, fallback: string) =>
    path.basename(typeof n === 'string' && n.trim() ? n : fallback).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || fallback;
  h('file:saveText', async ({ name, content }: { name: string; content: string }) => {
    const text = asString(content, MAX_FILE_BYTES);
    const r = await dialog.showSaveDialog(win!, { title: 'Salvar arquivo', defaultPath: fileName(name, 'codigo.txt') });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, text, 'utf8');
    return r.filePath;
  });
  h('file:saveZip', async ({ name, files }: { name: string; files: { name: string; content: string }[] }) => {
    if (!Array.isArray(files) || files.length === 0 || files.length > 300) throw new Error('Nada para salvar.');
    let total = 0;
    const clean = files.map((f) => {
      const content = asString(f?.content, MAX_FILE_BYTES);
      total += content.length;
      return { name: asString(f?.name, 300), data: content };
    });
    if (total > MAX_FILE_BYTES) throw new Error('Os arquivos são grandes demais para um único ZIP.');
    const r = await dialog.showSaveDialog(win!, { title: 'Salvar todos os arquivos (.zip)', defaultPath: fileName(name, 'projeto.zip'), filters: [{ name: 'ZIP', extensions: ['zip'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, createZip(clean));
    return r.filePath;
  });

  // ---- dados do usuário
  h('data:export', async () => {
    const r = await dialog.showSaveDialog(win!, { defaultPath: 'forge-conversas.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, JSON.stringify(store.exportAll(), null, 2));
    return r.filePath;
  });
  h('data:deleteChats', () => store.deleteAllData());
  h('data:deleteKeys', () => {
    vault.deleteAll();
    store.setSetting('providers', defaultProviders());
  });
  h('app:info', () => ({
    version: app.getVersion(),
    dataDir: dataDir(),
    engineDir: engine.root,
    logFile: path.join(dataDir(), 'logs', 'forge.log'),
    engineLog: path.join(dataDir(), 'logs', 'llama-server.log'),
    platform: `${process.platform}/${process.arch}`,
  }));
  h('app:openDataDir', () => shell.openPath(dataDir()));
  h('app:openEngineDir', () => shell.openPath(engine.root));
  h('app:showEngineLog', () => {
    const f = path.join(dataDir(), 'logs', 'llama-server.log');
    if (fs.existsSync(f)) shell.showItemInFolder(f);
    else void shell.openPath(path.join(dataDir(), 'logs'));
  });
}

// ---------------------------------------------------------------- janela
function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 860,
    minHeight: 560,
    backgroundColor: '#121418',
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
    /* ignorar */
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
    engine = new EngineManager(engineDir(), {
      releaseUrl: process.env.FORGE_LLAMA_RELEASE_URL || undefined,
      hfBase: process.env.FORGE_HF_BASE || undefined,
    });
    if (process.env.FORGE_LLAMA_RELEASE_URL || process.env.FORGE_HF_BASE) log('fontes de download alternativas em uso (modo de teste)');
    ai = new LocalAI({ engine, totalRamGB: totalRamGB(), cpuOnly: getCpuOnly, logDir: path.join(dataDir(), 'logs') });
    ai.onStatus((s) => send('local:status', s));
    registerIpc();
    createWindow();
    // Se a IA já está instalada, começa a carregá-la agora para estar pronta quando o usuário escrever.
    warmUp('auto start');
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  // Ao sair, encerra o processo da IA (ele ocupa vários GB de memória) antes de fechar.
  let quitting = false;
  app.on('before-quit', (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    const finish = () => {
      try {
        store?.close();
      } catch {
        /* ignorar */
      }
      app.exit(0);
    };
    setTimeout(finish, 6000).unref();
    void (ai ? ai.stop() : Promise.resolve()).then(finish, finish);
  });
  process.on('exit', () => ai?.killNow());
  app.on('window-all-closed', () => app.quit());
}
