import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { once } from 'node:events';

export type DownloadErrorCode = 'hash' | 'size' | 'http' | 'disk' | 'network' | 'aborted';

export class DownloadError extends Error {
  constructor(message: string, public readonly code: DownloadErrorCode, public readonly status?: number) {
    super(message);
    this.name = 'DownloadError';
  }
}

export interface DownloadProgress {
  done: number;
  total: number;
  phase: 'download' | 'verify';
}

export interface DownloadOptions {
  url: string;
  dest: string;
  expectedSize?: number;
  expectedSha256?: string;
  headers?: Record<string, string>;
  onProgress?: (p: DownloadProgress) => void;
  signal?: AbortSignal;
  /** Tentativas extras após falhas de rede (retoma do ponto em que parou). */
  retries?: number;
  /** Sem receber dados por este tempo = conexão considerada travada. */
  stallMs?: number;
  /** Espera antes da 1ª nova tentativa; dobra a cada falha (máx. 15 s). */
  retryBaseMs?: number;
  fetchImpl?: typeof fetch;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DownloadError('Cancelado.', 'aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DownloadError('Cancelado.', 'aborted')); }, { once: true });
  });

export async function sha256File(file: string, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<string> {
  const total = fs.statSync(file).size;
  const hash = crypto.createHash('sha256');
  let done = 0;
  let last = 0;
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })) {
    if (signal?.aborted) throw new DownloadError('Cancelado.', 'aborted');
    hash.update(chunk as Buffer);
    done += (chunk as Buffer).length;
    const now = Date.now();
    if (now - last > 150) { last = now; onProgress?.(done, total); }
  }
  onProgress?.(total, total);
  return hash.digest('hex');
}

/**
 * Baixa um arquivo grande com: retomada (Range) após quedas de rede, detecção de conexão travada,
 * verificação de tamanho e de SHA-256. O arquivo só recebe o nome final depois de verificado.
 */
export async function downloadFile(o: DownloadOptions): Promise<void> {
  const f = o.fetchImpl ?? fetch;
  const part = o.dest + '.part';
  const retries = o.retries ?? 6;
  const stallMs = o.stallMs ?? 45_000;
  fs.mkdirSync(path.dirname(o.dest), { recursive: true });

  if (fs.existsSync(o.dest)) {
    // Só é renomeado para o nome final depois de verificado, então tamanho igual = pronto.
    if (o.expectedSize !== undefined && fs.statSync(o.dest).size === o.expectedSize) {
      o.onProgress?.({ done: o.expectedSize, total: o.expectedSize, phase: 'download' });
      return;
    }
    fs.unlinkSync(o.dest);
  }

  let lastEmit = 0;
  const emit = (p: DownloadProgress, force = false) => {
    const now = Date.now();
    if (force || now - lastEmit >= 150) {
      lastEmit = now;
      o.onProgress?.(p);
    }
  };

  const attemptOnce = async (): Promise<void> => {
    let existing = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (o.expectedSize !== undefined && existing > o.expectedSize) {
      fs.unlinkSync(part);
      existing = 0;
    }
    if (o.expectedSize === undefined || existing < o.expectedSize) {
      const controller = new AbortController();
      const onUserAbort = () => controller.abort();
      o.signal?.addEventListener('abort', onUserAbort, { once: true });
      let stall: NodeJS.Timeout | undefined;
      const arm = () => {
        clearTimeout(stall);
        stall = setTimeout(() => controller.abort(), stallMs);
      };
      try {
        arm();
        const headers: Record<string, string> = { ...(o.headers ?? {}) };
        if (existing > 0) headers.Range = `bytes=${existing}-`;
        let res: Response;
        try {
          res = await f(o.url, { headers, signal: controller.signal });
        } catch (e) {
          if (o.signal?.aborted) throw new DownloadError('Cancelado.', 'aborted');
          throw new DownloadError(`Falha de rede: ${(e as Error).message}`, 'network');
        }
        if (res.status === 416 && existing > 0) {
          fs.unlinkSync(part);
          throw new DownloadError('O servidor recusou a retomada; recomeçando.', 'network');
        }
        if (!res.ok) throw new DownloadError(`O servidor respondeu HTTP ${res.status} para ${new URL(o.url).host}.`, 'http', res.status);

        let flags = 'a';
        let start = existing;
        if (existing > 0 && res.status === 206) {
          const m = /bytes (\d+)-/.exec(res.headers.get('content-range') ?? '');
          if (!m || Number(m[1]) !== existing) {
            fs.unlinkSync(part);
            throw new DownloadError('Resposta de retomada inesperada; recomeçando.', 'network');
          }
        } else {
          flags = 'w'; // 200: o servidor ignorou o Range (ou é o começo)
          start = 0;
        }
        const len = Number(res.headers.get('content-length') ?? NaN);
        const total = o.expectedSize ?? (Number.isFinite(len) ? start + len : 0);

        const out = fs.createWriteStream(part, { flags });
        let writeErr: Error | null = null;
        out.on('error', (e) => { writeErr = e; });
        let done = start;
        try {
          if (!res.body) throw new DownloadError('Resposta sem conteúdo.', 'network');
          const reader = res.body.getReader();
          for (;;) {
            let chunk: ReadableStreamReadResult<Uint8Array>;
            try {
              chunk = await reader.read();
            } catch (e) {
              if (o.signal?.aborted) throw new DownloadError('Cancelado.', 'aborted');
              throw new DownloadError(`Conexão interrompida: ${(e as Error).message}`, 'network');
            }
            if (chunk.done) break;
            arm();
            if (writeErr) throw writeErr;
            if (!out.write(chunk.value)) await once(out, 'drain');
            done += chunk.value.length;
            emit({ done, total, phase: 'download' });
          }
        } finally {
          await new Promise<void>((r) => out.end(() => r()));
        }
        if (writeErr) {
          const code = (writeErr as NodeJS.ErrnoException).code;
          throw new DownloadError(code === 'ENOSPC' ? 'Sem espaço livre no disco.' : `Erro ao gravar no disco: ${(writeErr as Error).message}`, 'disk');
        }
        emit({ done, total: total || done, phase: 'download' }, true);
      } finally {
        clearTimeout(stall);
        o.signal?.removeEventListener('abort', onUserAbort);
      }
    }

    const size = fs.statSync(part).size;
    if (o.expectedSize !== undefined && size < o.expectedSize) throw new DownloadError(`Download incompleto (${size} de ${o.expectedSize} bytes).`, 'network');
    if (o.expectedSize !== undefined && size > o.expectedSize) {
      fs.unlinkSync(part);
      throw new DownloadError('O arquivo baixado é maior que o esperado.', 'size');
    }
  };

  for (let attempt = 0; ; attempt++) {
    try {
      await attemptOnce();
      break;
    } catch (e) {
      const err = e as DownloadError;
      if (o.signal?.aborted || err.code === 'aborted') throw new DownloadError('Cancelado.', 'aborted');
      const retryable = err.code === 'network' || (err.code === 'http' && (err.status === 429 || (err.status ?? 0) >= 500));
      if (!retryable || attempt >= retries) throw err;
      await sleep(Math.min((o.retryBaseMs ?? 1000) * 2 ** attempt, 15_000), o.signal);
    }
  }

  if (o.expectedSha256) {
    const total = fs.statSync(part).size;
    const digest = await sha256File(part, (d, t) => o.onProgress?.({ done: d, total: t || total, phase: 'verify' }), o.signal);
    if (digest.toLowerCase() !== o.expectedSha256.toLowerCase()) {
      fs.unlinkSync(part);
      throw new DownloadError('O checksum SHA-256 do arquivo baixado não confere com o publicado. O arquivo foi descartado.', 'hash');
    }
  }
  fs.renameSync(part, o.dest);
}
