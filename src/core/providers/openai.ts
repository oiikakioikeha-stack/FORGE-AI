import { ChatMessage, ChatOptions, ChatResult, Provider, ProviderConfig, ProviderError } from './types';
import { failIfNotOk, joinUrl, readSse } from './stream';

/** Works for OpenAI and any server exposing the OpenAI chat-completions API. */
export class OpenAIProvider implements Provider {
  constructor(readonly config: ProviderConfig) {}

  async chat(messages: ChatMessage[], opts: ChatOptions): Promise<ChatResult> {
    if (!this.config.apiKey && this.config.kind === 'openai') {
      throw new ProviderError('Chave de API da OpenAI não configurada.', this.config.id, 401);
    }
    const body: Record<string, unknown> = {
      model: opts.model,
      messages,
      stream: true,
    };
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    // OpenAI's newer models want max_completion_tokens; every other OpenAI-compatible server
    // (llama.cpp, LM Studio, vLLM…) understands the classic max_tokens.
    if (opts.maxTokens !== undefined) {
      if (this.config.kind === 'openai') body.max_completion_tokens = opts.maxTokens;
      else body.max_tokens = opts.maxTokens;
    }

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.config.apiKey) headers.authorization = `Bearer ${this.config.apiKey}`;

    let res: Response;
    try {
      res = await fetch(joinUrl(this.config.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: opts.signal,
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new ProviderError(`Falha de rede com ${this.config.label}: ${(e as Error).message}`, this.config.id);
    }
    await failIfNotOk(res, this.config.label);

    let text = '';
    let finishReason: string | undefined;
    for await (const ev of readSse(res)) {
      const choice = (ev as { choices?: { delta?: { content?: string }; finish_reason?: string | null }[] }).choices?.[0];
      const chunk = choice?.delta?.content;
      if (chunk) {
        text += chunk;
        opts.onToken?.(chunk);
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
    }
    return { text, provider: this.config.id, model: opts.model, finishReason };
  }

  async listModels(): Promise<string[]> {
    const headers: Record<string, string> = {};
    if (this.config.apiKey) headers.authorization = `Bearer ${this.config.apiKey}`;
    const res = await fetch(joinUrl(this.config.baseUrl, '/models'), { headers });
    await failIfNotOk(res, this.config.label);
    const json = (await res.json()) as { data?: { id: string }[] };
    return (json.data ?? []).map((m) => m.id);
  }
}
