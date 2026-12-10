import { ChatMessage, ChatOptions, ChatResult, Provider, ProviderConfig, ProviderError } from './types';
import { failIfNotOk, joinUrl, readLines } from './stream';

/** Local models through Ollama (default http://127.0.0.1:11434). No API key needed. */
export class OllamaProvider implements Provider {
  constructor(readonly config: ProviderConfig) {}

  async chat(messages: ChatMessage[], opts: ChatOptions): Promise<ChatResult> {
    const options: Record<string, unknown> = {};
    if (opts.temperature !== undefined) options.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) options.num_predict = opts.maxTokens;
    let res: Response;
    try {
      res = await fetch(joinUrl(this.config.baseUrl, '/api/chat'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: opts.model, messages, stream: true, options }),
        signal: opts.signal,
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new ProviderError(
        `Não foi possível conectar ao Ollama em ${this.config.baseUrl}. Ele está instalado e em execução?`,
        this.config.id,
      );
    }
    await failIfNotOk(res, this.config.label);

    let text = '';
    for await (const line of readLines(res)) {
      if (!line.trim()) continue;
      let obj: { message?: { content?: string }; error?: string };
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj.error) throw new ProviderError(`Ollama: ${obj.error}`, this.config.id, undefined, false);
      const chunk = obj.message?.content;
      if (chunk) {
        text += chunk;
        opts.onToken?.(chunk);
      }
    }
    return { text, provider: this.config.id, model: opts.model };
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(joinUrl(this.config.baseUrl, '/api/tags'));
    await failIfNotOk(res, this.config.label);
    const json = (await res.json()) as { models?: { name: string }[] };
    return (json.models ?? []).map((m) => m.name);
  }
}
