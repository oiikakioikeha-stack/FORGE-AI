import { ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';

export class LlamaStartError extends Error {
  constructor(message: string, readonly exitCode: number | null, readonly logTail: string) {
    super(message);
    this.name = 'LlamaStartError';
  }
}

/** Erro de "parado de propósito" (nome AbortError, como o das requisições canceladas). */
export function abortError(message = 'A inicialização da IA foi interrompida.'): Error {
  const e = new Error(message);
  e.name = 'AbortError';
  return e;
}
export const isAbort = (e: unknown): boolean => (e as { name?: string } | null)?.name === 'AbortError';

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

/** Traduz códigos de saída do Windows que aparecem quando o executável nem chega a rodar. */
export function explainExit(code: number | null): string | null {
  if (code === null) return null;
  switch (code >>> 0) {
    case 0xc0000135:
      return 'O Windows não encontrou uma biblioteca necessária (DLL). Costuma ser o "Microsoft Visual C++ Redistributable" (x64) ou o driver de vídeo (Vulkan) que falta. Instalar o redistribuível pelo site da Microsoft e atualizar o driver de vídeo resolve.';
    case 0xc000001d:
      return 'O processador não suporta as instruções exigidas por esse pacote do motor (provavelmente AVX2).';
    case 0xc0000005:
      return 'O motor de IA travou ao iniciar (acesso inválido à memória). Pode ser um driver de vídeo incompatível; ative "Usar somente o processador" nas configurações.';
    case 0xc00000fd:
      return 'O motor de IA estourou a pilha ao iniciar.';
    default:
      return null;
  }
}

/** Procura no registro do motor causas conhecidas e devolve uma explicação curta. */
export function diagnoseLog(log: string): string | null {
  if (/out of memory|failed to allocate|unable to allocate|ErrorOutOfDeviceMemory|bad_alloc|insufficient memory|not enough memory/i.test(log)) {
    return 'Memória insuficiente para esse modelo. Escolha um modelo menor ou ative "Usar somente o processador" para usar a memória RAM em vez da memória da placa de vídeo.';
  }
  if (/unknown model architecture|unsupported model|error loading model|failed to load model|invalid magic|not a gguf/i.test(log)) {
    return 'O motor não conseguiu carregar o modelo: o arquivo pode estar corrompido ou ser de um tipo que esta versão do motor não entende. Reinstale o modelo ou o motor.';
  }
  if (/unrecognized (option|argument)|unknown (option|argument)|invalid (option|argument)/i.test(log)) {
    return 'Esta versão do motor não aceitou um dos parâmetros de inicialização.';
  }
  if (/address already in use|failed to bind|couldn't bind/i.test(log)) {
    return 'A porta local escolhida já estava em uso. Tente novamente.';
  }
  return null;
}

export interface ServerOptions {
  exe: string;
  model: string;
  ctx: number;
  /** Camadas na placa de vídeo; 0 = só processador. */
  ngl: number;
  threads?: number;
  healthTimeoutMs?: number;
  extraArgs?: string[];
  logFile?: string;
}

export type ServerState = 'stopped' | 'starting' | 'ready';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Roda o llama-server do llama.cpp em 127.0.0.1 e espera o modelo terminar de carregar. */
export class LlamaServer {
  private child: ChildProcess | null = null;
  private lines: string[] = [];
  private partial = '';
  private logStream: fs.WriteStream | null = null;
  /** Sobe a cada stop(): um start() em andamento percebe que alguém o interrompeu. */
  private gen = 0;
  /** Processos que nós mesmos encerramos (a saída deles não é uma falha de inicialização). */
  private readonly killedByUs = new WeakSet<ChildProcess>();
  /** Encerramentos em andamento: quem pede stop() só volta quando o processo realmente morreu. */
  private readonly kills = new Set<Promise<void>>();
  port = 0;
  state: ServerState = 'stopped';
  onUnexpectedExit?: (code: number | null) => void;

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }
  get pid(): number | undefined {
    return this.child?.pid;
  }
  tail(n = 30): string {
    return this.lines.slice(-n).join('\n');
  }

  private ingest(chunk: Buffer): void {
    const text = this.partial + chunk.toString('utf8');
    const parts = text.split(/\r?\n/);
    this.partial = parts.pop() ?? '';
    for (const l of parts) {
      if (!l) continue;
      this.lines.push(l.length > 600 ? l.slice(0, 600) + '…' : l);
      if (this.lines.length > 300) this.lines.shift();
      this.logStream?.write(l + '\n');
    }
  }

  /**
   * Inicia o servidor e só volta quando o modelo terminou de carregar.
   * Se stop() (ou o `signal`) interromper no meio, falha com AbortError — nunca com LlamaStartError,
   * para quem chamou saber que não houve problema no motor.
   */
  async start(o: ServerOptions, signal?: AbortSignal): Promise<void> {
    await this.stop();
    const mine = this.gen;
    const interrupted = () => this.gen !== mine || signal?.aborted === true;
    if (interrupted()) throw abortError();
    this.lines = [];
    this.partial = '';
    this.port = await freePort();
    if (interrupted()) throw abortError();
    const args = ['-m', o.model, '--host', '127.0.0.1', '--port', String(this.port), '-c', String(o.ctx), '-ngl', String(o.ngl)];
    if (o.threads) args.push('-t', String(o.threads));
    if (o.extraArgs) args.push(...o.extraArgs);

    const cwd = path.dirname(o.exe);
    const env: NodeJS.ProcessEnv = { ...process.env };
    // As bibliotecas do pacote ficam ao lado do executável.
    if (process.platform === 'linux') env.LD_LIBRARY_PATH = [cwd, env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    if (process.platform === 'darwin') env.DYLD_LIBRARY_PATH = [cwd, env.DYLD_LIBRARY_PATH].filter(Boolean).join(':');

    let myLog: fs.WriteStream | null = null;
    if (o.logFile) {
      try {
        fs.mkdirSync(path.dirname(o.logFile), { recursive: true });
        myLog = fs.createWriteStream(o.logFile, { flags: 'w' });
      } catch {
        myLog = null;
      }
    }
    this.logStream = myLog;

    this.state = 'starting';
    const child = spawn(o.exe, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    child.stdout?.on('data', (b: Buffer) => this.ingest(b));
    child.stderr?.on('data', (b: Buffer) => this.ingest(b));

    const gate = new AbortController();
    const onAbort = () => gate.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    const died = new Promise<never>((_, reject) => {
      child.once('error', (e) => reject(new LlamaStartError(`Não consegui iniciar o motor de IA: ${e.message}`, null, this.tail())));
      child.once('exit', (code, sig) => {
        myLog?.end();
        if (this.logStream === myLog) this.logStream = null;
        if (this.child === child) {
          this.child = null;
          const wasReady = this.state === 'ready';
          this.state = 'stopped';
          if (wasReady) {
            this.onUnexpectedExit?.(code);
            return;
          }
        }
        if (this.killedByUs.has(child)) reject(abortError());
        else reject(new LlamaStartError(`O motor de IA encerrou ao iniciar (${code !== null ? `código ${code >>> 0}` : `sinal ${sig}`}).`, code, this.tail()));
      });
    });
    died.catch(() => undefined);

    const deadline = Date.now() + (o.healthTimeoutMs ?? 10 * 60_000);
    const waitHealthy = async (): Promise<void> => {
      for (;;) {
        if (gate.signal.aborted) {
          if (signal?.aborted) throw abortError();
          return;
        }
        if (Date.now() > deadline) throw new LlamaStartError('O motor de IA demorou demais para carregar o modelo.', null, this.tail());
        try {
          const res = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
          if (res.ok) return;
        } catch {
          /* ainda subindo */
        }
        await sleep(300);
      }
    };

    try {
      await Promise.race([waitHealthy(), died]);
      if (this.child !== child) throw this.killedByUs.has(child) ? abortError() : new LlamaStartError('O motor de IA foi encerrado antes de ficar pronto.', null, this.tail());
      if (signal?.aborted) throw abortError();
      this.state = 'ready';
    } catch (e) {
      // Só recolhe o processo se ele ainda é o nosso: um start() mais novo pode já ter assumido o lugar.
      if (this.child === child) await this.stop();
      throw e;
    } finally {
      gate.abort();
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Mata o processo sem esperar (usado apenas quando o app está fechando). */
  killNow(): void {
    try {
      this.child?.kill();
    } catch {
      /* já saiu */
    }
  }

  /** Para o servidor (e qualquer inicialização em andamento). Só volta depois que o processo saiu. */
  async stop(): Promise<void> {
    this.gen++;
    const c = this.child;
    this.child = null;
    this.state = 'stopped';
    if (c) {
      this.killedByUs.add(c);
      const k = this.terminate(c);
      this.kills.add(k);
      void k.finally(() => this.kills.delete(k));
    }
    // Vale também para quem chega enquanto outra chamada ainda está esperando o processo morrer.
    while (this.kills.size) await Promise.all([...this.kills]);
  }

  private async terminate(c: ChildProcess): Promise<void> {
    // pid indefinido = o processo nunca chegou a existir (ex.: executável ausente): nada a esperar
    if (c.pid === undefined || c.exitCode !== null || c.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        try {
          c.kill('SIGKILL');
        } catch {
          /* já saiu */
        }
        resolve();
      }, 4000);
      c.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      try {
        c.kill();
      } catch {
        clearTimeout(t);
        resolve();
      }
    });
  }
}
