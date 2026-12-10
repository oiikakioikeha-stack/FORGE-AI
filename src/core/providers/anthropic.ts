import { ChatMessage, ChatOptions, ChatResult, Provider, ProviderConfig, ProviderError } from './types';
import { failIfNotOk, joinUrl, readSse } from './stream';

export class AnthropicProvider implements Provider {
  constructor(readonly config: ProviderConfig) {}

  async chat(messages: ChatMessage[], opts: ChatOptions): Promise<ChatResult> {
    if (!this.config.apiKey) throw new ProviderError('Chave de API da Anthropic não configurada.', this.config.id, 401);
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const turns = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
    const body: Record<string, unknown> = {
      model: opts.model,
      max_tokens: opts.maxTokens ?? 8192,
      messages: turns,
      stream: true,
    };
    if (system) body.system = system;
    if (opts.temperature !== undefined) body.temperature = opts.temperature;

    let res: Response;
    try {
      res = await fetch(joinUrl(this.config.baseUrl, '/v1/messages'), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.config.apiKey,
          'anthropic-version': '2023-06-01',
        },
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
      const e = ev as { type?: string; delta?: { type?: string; text?: string }; error?: { message?: string } };
      if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
        text += e.delta.text;
        opts.onToken?.(e.delta.text);
      } else if (e.type === 'error') {
        throw new ProviderError(`${this.config.label}: ${e.error?.message ?? 'erro no stream'}`, this.config.id);
      }
    }
    return { text, provider: this.config.id, model: opts.model };
  }
}
