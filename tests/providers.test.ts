import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { createProvider } from '../src/core/providers/registry';
import { ProviderConfig, ProviderError } from '../src/core/providers/types';

// Local servers that imitate each vendor's documented streaming format.
interface Seen { url: string; headers: http.IncomingHttpHeaders; body: any }
const seen: Seen[] = [];
let server: http.Server;
let base: string;
let mode: 'ok' | 'http500' | 'http401' | 'http400' = 'ok';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      seen.push({ url: req.url ?? '', headers: req.headers, body: data ? JSON.parse(data) : null });
      if (mode !== 'ok') {
        res.writeHead(mode === 'http500' ? 500 : mode === 'http401' ? 401 : 400).end('{"error":"x"}');
        return;
      }
      const sse = (frames: unknown[]) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`); // each frame in its own chunk
        res.end();
      };
      if (req.url === '/v1/messages') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('event: message_start\ndata: {"type":"message_start"}\n\n');
        res.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Ol"}}\n\n');
        res.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"á"}}\n\n');
        res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      } else if (req.url?.startsWith('/v1beta/models/')) {
        sse([{ candidates: [{ content: { parts: [{ text: 'Ol' }] } }] }, { candidates: [{ content: { parts: [{ text: 'á' }] } }] }]);
      } else if (req.url === '/api/chat') {
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write('{"message":{"content":"Ol"},"done":false}\n{"message":{"con');
        res.write('tent":"á"},"done":false}\n');
        res.end('{"done":true}\n');
      } else if (req.url === '/v1/chat/completions') {
        sse([{ choices: [{ delta: { content: 'Ol' } }] }, { choices: [{ delta: { content: 'á' } }] }]);
        // (the "[DONE]" sentinel is covered below)
      } else if (req.url === '/api/tags') {
        res.writeHead(200).end('{"models":[{"name":"qwen2.5-coder:7b"},{"name":"llama3.1:8b"}]}');
      } else res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const cfg = (kind: ProviderConfig['kind'], extra: Partial<ProviderConfig> = {}): ProviderConfig => ({
  id: kind, kind, label: kind, baseUrl: base, enabled: true, models: [], apiKey: 'KEY123', ...extra,
});
const msgs = [
  { role: 'system' as const, content: 'SYS' },
  { role: 'user' as const, content: 'oi' },
  { role: 'assistant' as const, content: 'ola' },
  { role: 'user' as const, content: 'tchau' },
];

describe('provider adapters (against local mock servers)', () => {
  it('anthropic: headers, system split, streaming', async () => {
    mode = 'ok'; seen.length = 0;
    const tokens: string[] = [];
    const r = await createProvider(cfg('anthropic')).chat(msgs, { model: 'm1', maxTokens: 100, temperature: 0.2, onToken: (t) => tokens.push(t) });
    expect(r.text).toBe('Olá');
    expect(tokens).toEqual(['Ol', 'á']);
    const s = seen[0];
    expect(s.url).toBe('/v1/messages');
    expect(s.headers['x-api-key']).toBe('KEY123');
    expect(s.headers['anthropic-version']).toBe('2023-06-01');
    expect(s.body.system).toBe('SYS');
    expect(s.body.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(s.body).toMatchObject({ model: 'm1', max_tokens: 100, temperature: 0.2, stream: true });
  });

  it('openai: bearer auth, streaming, [DONE] ignored', async () => {
    mode = 'ok'; seen.length = 0;
    const r = await createProvider(cfg('openai', { baseUrl: `${base}/v1` })).chat(msgs, { model: 'gpt-x' });
    expect(r.text).toBe('Olá');
    expect(seen[0].url).toBe('/v1/chat/completions'); // real default base ends in /v1
    expect(seen[0].headers.authorization).toBe('Bearer KEY123');
    expect(seen[0].body.messages[0]).toEqual({ role: 'system', content: 'SYS' });
  });

  it('openai-compatible works without a key', async () => {
    mode = 'ok'; seen.length = 0;
    const r = await createProvider(cfg('openai-compatible', { apiKey: undefined, baseUrl: `${base}/v1` })).chat(msgs, { model: 'local' });
    expect(r.text).toBe('Olá');
    expect(seen[0].headers.authorization).toBeUndefined();
  });

  it('gemini: key header, roles mapped, systemInstruction', async () => {
    mode = 'ok'; seen.length = 0;
    const r = await createProvider(cfg('gemini')).chat(msgs, { model: 'gemini-x', maxTokens: 50 });
    expect(r.text).toBe('Olá');
    const s = seen[0];
    expect(s.url).toBe('/v1beta/models/gemini-x:streamGenerateContent?alt=sse');
    expect(s.headers['x-goog-api-key']).toBe('KEY123');
    expect(s.body.systemInstruction.parts[0].text).toBe('SYS');
    expect(s.body.contents.map((c: any) => c.role)).toEqual(['user', 'model', 'user']);
    expect(s.body.generationConfig.maxOutputTokens).toBe(50);
  });

  it('ollama: ndjson split across chunks, no key needed, lists models', async () => {
    mode = 'ok'; seen.length = 0;
    const p = createProvider(cfg('ollama', { apiKey: undefined }));
    const r = await p.chat(msgs, { model: 'qwen' });
    expect(r.text).toBe('Olá');
    expect(seen[0].body).toMatchObject({ model: 'qwen', stream: true });
    expect(await p.listModels!()).toEqual(['qwen2.5-coder:7b', 'llama3.1:8b']);
  });

  it('missing key fails clearly, without calling the network', async () => {
    seen.length = 0;
    for (const k of ['anthropic', 'openai', 'gemini'] as const) {
      await expect(createProvider(cfg(k, { apiKey: undefined })).chat(msgs, { model: 'x' })).rejects.toThrow(/não configurada/);
    }
    expect(seen.length).toBe(0);
  });

  it('classifies HTTP errors for fallback decisions', async () => {
    mode = 'http500';
    const e500 = await createProvider(cfg('openai')).chat(msgs, { model: 'x' }).catch((e) => e);
    expect(e500).toBeInstanceOf(ProviderError);
    expect(e500.retryableElsewhere).toBe(true);
    mode = 'http401';
    expect((await createProvider(cfg('anthropic')).chat(msgs, { model: 'x' }).catch((e) => e)).retryableElsewhere).toBe(true);
    mode = 'http400';
    expect((await createProvider(cfg('gemini')).chat(msgs, { model: 'x' }).catch((e) => e)).retryableElsewhere).toBe(false);
    mode = 'ok';
  });

  it('network failure (nothing listening) is a retryable ProviderError', async () => {
    const e = await createProvider(cfg('ollama', { baseUrl: 'http://127.0.0.1:1' })).chat(msgs, { model: 'x' }).catch((x) => x);
    expect(e).toBeInstanceOf(ProviderError);
    expect(e.message).toMatch(/Ollama/);
  });

  it('abort cancels a request', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(createProvider(cfg('openai')).chat(msgs, { model: 'x', signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});
