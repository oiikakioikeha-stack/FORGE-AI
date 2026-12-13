import * as path from 'node:path';
import { ModelEntry, contextFor } from './catalog';
import { EngineManager, InstallProgress, RuntimeKind, reportOf } from './engine';
import { replyBudget } from './history';
import { ProviderConfig } from './providers/types';
import { LlamaServer, LlamaStartError, abortError, diagnoseLog, explainExit, isAbort } from './server';

export type LocalPhase = 'not-installed' | 'installing' | 'installed' | 'starting' | 'ready' | 'error';

export interface LocalStatus {
  phase: LocalPhase;
  progress?: InstallProgress;
  /** Texto curto para o usuário. */
  detail?: string;
  /** Detalhes para quem for investigar (registro do motor). */
  technical?: string;
  model?: string;
  mode?: 'gpu' | 'cpu';
  ctx?: number;
}

export class LocalNotReadyError extends Error {
  constructor(message = 'A IA local ainda não está instalada.') {
    super(message);
    this.name = 'LocalNotReadyError';
  }
}

interface Attempt {
  kind: RuntimeKind;
  ngl: number;
}
const label = (a: Attempt) => `${a.kind === 'gpu' ? 'motor com placa de vídeo' : 'motor só-processador'} (ngl=${a.ngl})`;
/** Cancelamento vindo do servidor (AbortError) ou de um download interrompido (code 'aborted'). */
const wasCancelled = (e: unknown) => isAbort(e) || (e as { code?: string } | null)?.code === 'aborted';

export interface LocalAIOptions {
  engine: EngineManager;
  totalRamGB: number;
  platform?: NodeJS.Platform;
  /** O usuário pediu para não usar a placa de vídeo. */
  cpuOnly?: () => boolean;
  server?: LlamaServer;
  /** Pasta onde gravar o registro do motor (llama-server.log). */
  logDir?: string;
  startTimeoutMs?: number;
}

/** Junta instalação, inicialização e estado da IA local num só lugar. */
export class LocalAI {
  private readonly engine: EngineManager;
  private readonly server: LlamaServer;
  private readonly platform: NodeJS.Platform;
  private cur: LocalStatus = { phase: 'not-installed' };
  private readonly listeners = new Set<(s: LocalStatus) => void>();
  private installCtl: AbortController | null = null;
  private installing: Promise<boolean> | null = null;
  private starting: Promise<void> | null = null;
  private startCtl: AbortController | null = null;
  private ctxUsed = 4096;

  constructor(private readonly o: LocalAIOptions) {
    this.engine = o.engine;
    this.server = o.server ?? new LlamaServer();
    this.platform = o.platform ?? process.platform;
    this.server.onUnexpectedExit = (code) => {
      this.set({ phase: 'installed', detail: `O motor de IA parou (código ${code === null ? '?' : code >>> 0}). Ele será reiniciado na próxima mensagem.` });
    };
    this.refresh();
  }

  // ---- estado -------------------------------------------------------------------------------
  status(): LocalStatus {
    return this.cur;
  }
  onStatus(fn: (s: LocalStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private set(s: LocalStatus): void {
    this.cur = s;
    for (const fn of this.listeners) fn(s);
  }
  /** Recalcula o estado a partir do que está instalado (não mexe se há algo em andamento). */
  refresh(): void {
    if (this.installing || this.starting || this.server.state !== 'stopped') return;
    const installed = this.engine.activeModel() !== null;
    this.set(installed ? { phase: 'installed' } : { phase: 'not-installed' });
  }
  isReady(): boolean {
    return this.server.state === 'ready';
  }
  contextSize(): number {
    return this.ctxUsed;
  }
  /** PID do processo do motor (para diagnóstico e testes). */
  pid(): number | undefined {
    return this.server.pid;
  }
  private cpuOnly(): boolean {
    return this.o.cpuOnly?.() ?? false;
  }
  private installKind(): RuntimeKind {
    return this.platform === 'win32' && !this.cpuOnly() ? 'gpu' : 'cpu';
  }

  // ---- instalação ---------------------------------------------------------------------------
  /** Instala motor + modelo. Devolve false se falhou ou foi cancelado (o status explica). */
  install(entry: ModelEntry): Promise<boolean> {
    if (this.installing) return this.installing;
    const ctl = new AbortController();
    this.installCtl = ctl;
    this.installing = (async () => {
      try {
        await this.halt();
        this.set({ phase: 'installing', progress: { stage: 'runtime', step: 1, steps: 1, phase: 'lookup', label: 'Preparando…', done: 0, total: 0, speedBps: 0, etaSec: null } });
        await this.engine.install(entry, this.installKind(), (p) => this.set({ phase: 'installing', progress: p }), ctl.signal);
        this.set({ phase: 'installed' });
        return true;
      } catch (e) {
        const err = e as Error;
        if (ctl.signal.aborted || (err as { code?: string }).code === 'aborted') {
          this.set({ phase: this.engine.activeModel() ? 'installed' : 'not-installed', detail: 'Instalação cancelada. O que já foi baixado será aproveitado na próxima vez.' });
        } else {
          // Com um modelo já instalado o chat continua usável; o motivo da falha segue em "detail".
          this.set({ phase: this.engine.activeModel() ? 'installed' : 'error', detail: err.message, technical: [reportOf(err), err.stack].filter(Boolean).join('\n\n') });
        }
        return false;
      } finally {
        this.installing = null;
        this.installCtl = null;
      }
    })();
    return this.installing;
  }
  cancelInstall(): void {
    this.installCtl?.abort();
  }
  isInstalling(): boolean {
    return this.installing !== null;
  }

  // ---- execução -----------------------------------------------------------------------------
  private ladder(): Attempt[] {
    const gpuRuntime = this.engine.runtimeExe('gpu') !== null;
    const list: Attempt[] = [];
    if (!this.cpuOnly() && gpuRuntime) list.push({ kind: 'gpu', ngl: 99 });
    if (gpuRuntime) list.push({ kind: 'gpu', ngl: 0 });
    list.push({ kind: 'cpu', ngl: 0 });
    const pref = this.engine.launchPref();
    if (pref && !(this.cpuOnly() && pref.ngl > 0)) {
      const i = list.findIndex((a) => a.kind === pref.kind && a.ngl === pref.ngl);
      if (i > 0) list.unshift(...list.splice(i, 1));
    }
    return list;
  }

  /**
   * Inicia o servidor local (ou aguarda o início em andamento).
   * Se alguém parar/trocar a IA no meio do carregamento, falha com AbortError (e não deixa nada rodando).
   */
  start(): Promise<void> {
    if (this.server.state === 'ready') return Promise.resolve();
    if (this.installing) return Promise.reject(new LocalNotReadyError('A instalação ainda está em andamento.'));
    if (this.starting) return this.starting;
    const ctl = new AbortController();
    this.startCtl = ctl;
    const run: Promise<void> = this.doStart(ctl.signal).finally(() => {
      if (this.starting === run) this.starting = null;
      if (this.startCtl === ctl) this.startCtl = null;
    });
    this.starting = run;
    return run;
  }

  /** Interrompe a inicialização em andamento e para o servidor. Só volta quando nada mais está rodando. */
  private async halt(): Promise<void> {
    this.startCtl?.abort();
    await this.server.stop();
    const pending = this.starting;
    if (pending) await pending.catch(() => undefined);
  }

  private async doStart(signal: AbortSignal): Promise<void> {
    const active = this.engine.activeModel();
    if (!active) {
      this.set({ phase: 'not-installed' });
      throw new LocalNotReadyError();
    }
    this.ctxUsed = contextFor(this.o.totalRamGB);
    this.set({ phase: 'starting', detail: 'Carregando a IA na memória… (a primeira vez pode levar alguns minutos)' });

    const failures: string[] = [];
    const hints: string[] = [];
    let installError: string | null = null;
    await this.ensureRuntime(signal, (e) => {
      installError = e.message;
      failures.push(`motor: ${[e.message, reportOf(e)].filter(Boolean).join('\n')}`);
    });
    for (const a of this.ladder()) {
      if (signal.aborted) throw abortError();
      let exe = this.engine.runtimeExe(a.kind);
      if (!exe) {
        try {
          this.set({ phase: 'starting', detail: 'Baixando o motor alternativo (só processador)…' });
          await this.engine.installRuntime(a.kind, (p) => this.set({ phase: 'starting', detail: 'Baixando o motor alternativo (só processador)…', progress: p }), signal);
          exe = this.engine.runtimeExe(a.kind);
        } catch (e) {
          if (signal.aborted || wasCancelled(e)) throw abortError();
          installError = (e as Error).message;
          failures.push(`${label(a)}: não foi possível instalar (${[(e as Error).message, reportOf(e)].filter(Boolean).join('\n')})`);
          continue;
        }
      }
      if (!exe) continue;
      this.set({ phase: 'starting', detail: a.ngl > 0 ? 'Carregando a IA na placa de vídeo…' : 'Carregando a IA no processador…' });
      try {
        await this.server.start({
          exe,
          model: active.file,
          ctx: this.ctxUsed,
          ngl: a.ngl,
          extraArgs: ['-np', '1'],
          logFile: this.o.logDir ? path.join(this.o.logDir, 'llama-server.log') : undefined,
          healthTimeoutMs: this.o.startTimeoutMs,
        }, signal);
        if (signal.aborted) {
          await this.server.stop();
          throw abortError();
        }
        this.engine.setLaunchPref({ kind: a.kind, ngl: a.ngl });
        this.set({ phase: 'ready', model: active.model.label, mode: a.ngl > 0 ? 'gpu' : 'cpu', ctx: this.ctxUsed });
        return;
      } catch (e) {
        if (isAbort(e)) throw e;
        if (signal.aborted) throw abortError(); // parado de propósito: não vale tentar a próxima opção
        if (e instanceof LlamaStartError) {
          const hint = explainExit(e.exitCode) ?? diagnoseLog(e.logTail);
          if (hint && !hints.includes(hint)) hints.push(hint);
          failures.push(`${label(a)}: ${e.message}\n${e.logTail}`);
        } else {
          failures.push(`${label(a)}: ${(e as Error).message}`);
        }
      }
    }
    // Se nenhum processo chegou a rodar, a causa útil é o erro de instalação (ex.: sem internet).
    const friendly =
      hints[0] ?? installError ?? 'Não consegui iniciar a IA local neste computador. Veja os detalhes técnicos abaixo ou tente reinstalar o motor nas configurações.';
    this.set({ phase: 'error', detail: friendly, technical: failures.join('\n\n---\n\n') });
    throw new Error(friendly);
  }

  /** Garante que exista o motor certo para este computador (ex.: depois de "reinstalar o motor"). */
  private async ensureRuntime(signal: AbortSignal, onError: (e: Error) => void): Promise<void> {
    const want = this.installKind();
    const have = (k: RuntimeKind) => this.engine.runtimeExe(k) !== null;
    const missing = want === 'gpu' ? !have('gpu') : !have('cpu') && !have('gpu');
    if (!missing) return;
    const detail = 'Baixando o motor de IA…';
    this.set({ phase: 'starting', detail });
    try {
      await this.engine.installRuntime(want, (p) => this.set({ phase: 'starting', detail, progress: p }), signal);
    } catch (e) {
      if (signal.aborted || wasCancelled(e)) throw abortError();
      onError(e as Error);
    }
  }

  async ensureReady(): Promise<ProviderConfig> {
    if (this.server.state !== 'ready') {
      if (this.installing) throw new LocalNotReadyError('A instalação ainda está em andamento.');
      if (!this.engine.activeModel()) throw new LocalNotReadyError();
      await this.start();
    }
    return this.providerConfig();
  }

  providerConfig(): ProviderConfig {
    return {
      id: 'local',
      kind: 'openai-compatible',
      label: 'IA local',
      baseUrl: `${this.server.baseUrl}/v1`,
      enabled: true,
      models: [{ id: 'local', label: this.cur.model ?? 'IA local', temperature: 0.2, maxTokens: replyBudget(this.ctxUsed) }],
    };
  }

  async stop(): Promise<void> {
    await this.halt();
    if (!this.installing) this.refresh();
  }

  async switchModel(id: string): Promise<void> {
    this.engine.setActive(id);
    await this.halt();
    this.refresh();
  }
  async removeModel(id: string): Promise<void> {
    const active = this.engine.activeModel();
    if (active?.model.id === id) await this.halt();
    this.engine.removeModel(id);
    this.refresh();
  }
  async resetRuntime(): Promise<void> {
    await this.halt();
    this.engine.removeRuntime('gpu');
    this.engine.removeRuntime('cpu');
    this.refresh();
  }
  /** Usa um .gguf que o usuário já tem (o arquivo não é copiado nem apagado). */
  async importModel(file: string): Promise<void> {
    this.engine.importModel(file); // valida o arquivo antes de mexer no que está rodando
    await this.halt();
    this.refresh();
  }
  /** Apaga motor e modelos baixados (arquivos importados pelo usuário são apenas esquecidos). */
  async wipe(): Promise<void> {
    this.cancelInstall();
    if (this.installing) await this.installing; // install() nunca rejeita: devolve false e deixa o motivo no status
    await this.halt();
    this.engine.wipe();
    this.refresh();
  }
  /** Encerra o processo do motor de forma síncrona (última chance, ao sair do app). */
  killNow(): void {
    this.server.killNow();
  }
}
