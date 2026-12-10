import { ProviderError } from './types';

/** Reads a fetch Response body line by line (handles chunk boundaries). */
export async function* readLines(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      yield buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
    }
  }
  buf += decoder.decode();
  if (buf.length) yield buf;
}

/** Yields parsed JSON payloads from Server-Sent-Events `data:` lines. */
export async function* readSse(res: Response): AsyncGenerator<unknown> {
  for await (const line of readLines(res)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      yield JSON.parse(data);
    } catch {
      /* ignore malformed keep-alive frames */
    }
  }
}

export async function failIfNotOk(res: Response, provider: string): Promise<void> {
  if (res.ok) return;
  let detail = '';
  try {
    detail = (await res.text()).slice(0, 500);
  } catch {
    /* ignore */
  }
  // 4xx other than auth/rate-limit are request problems; another provider will not fix them.
  const retryable = res.status === 401 || res.status === 403 || res.status === 408 || res.status === 429 || res.status >= 500;
  throw new ProviderError(`${provider} respondeu HTTP ${res.status}${detail ? `: ${detail}` : ''}`, provider, res.status, retryable);
}

export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
}
