import { ChatMessage, ChatOptions, ChatResult, Provider, ProviderConfig, ProviderError } from './types';
import { failIfNotOk, joinUrl, readSse } from './stream';

export class GeminiProvider implements Provider {
  constructor(readonly config: ProviderConfig) {}

  async chat(messages: ChatMessage[], opts: ChatOptions): Promise<ChatResult> {
    if (!this.config.apiKey) throw new ProviderError('Chave de API do Gemini não configurada.', this.config.id, 401);
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
    const body: Record<string, unknown> = { contents };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    const generationConfig: Record<string, unknown> = {};
    if (opts.temperature !== undefined) generationConfig.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) generationConfig.maxOutputTokens = opts.maxTokens;
    if (Object.keys(generationConfig).length) body.generationConfig = generationConfig;

    const url = joinUrl(this.config.baseUrl, `/v1beta/models/${encodeURIComponent(opts.model)}:streamGenerateContent?alt=sse`);
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.config.apiKey },
        body: JSON.stringify(body),
        signal: opts.signal,
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new ProviderError(`Falha de rede com ${this.config.label}: ${(e as Error).message}`, this.config.id);
    }
    await failIfNotOk(res, this.config.label);

    let text = '';
    for await (const ev of readSse(res)) {
      const parts = (ev as { candidates?: { content?: { parts?: { text?: string }[] } }[] }).candidates?.[0]?.content?.parts;
      for (const p of parts ?? []) {
        if (p.text) {
          text += p.text;
          opts.onToken?.(p.text);
        }
      }
    }
    return { text, provider: this.config.id, model: opts.model };
  }
}
